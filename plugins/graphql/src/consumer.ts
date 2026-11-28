import type { PluginHostInstance, PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { findType } from "./explore.ts";
import { endpointOf, Refusal } from "./host.ts";
import { inside } from "./library.ts";
import { Actions, type Params } from "./actions.ts";
import { blankSession, panelChildren, summaryText, type Session, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { operationNames, prepare } from "./run.ts";
import type { Schema, Service } from "./service.ts";
import {
  queryResult,
  refusal,
  schemaResult,
  wrongTool,
  type Result,
  type SchemaAsk,
} from "./tools.ts";
import { clip } from "./nodes.ts";

const json = (value: Result): PluginHostJson => value as unknown as PluginHostJson;
/** A published view travels in one 64 KiB frame; stay clear of it. */
const FRAME = 56000;
const SCHEMA_FILE = /\.(?:graphqls?|gql|json)$/iu;

interface QueryAsk {
  query?: string;
  variables?: string;
  operationName?: string;
  source?: string;
}

/** The tools, the /gql command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();
  /** Why a source could not be read, by source and configuration: a redraw does not ask the endpoint again. */
  private readonly failures = new Map<string, string>();
  private readonly actions: Actions;

  constructor(
    private readonly service: Service,
    private readonly publisher: Publisher,
  ) {
    this.actions = new Actions(service, this.failures);
  }

  get instance(): PluginHostInstance {
    return this.service.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = blankSession();
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.service.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    try {
      if (tool === "graphql.schema") {
        const ask = (input ?? {}) as SchemaAsk;
        const source = this.service.pick(config, session.extra, ask.source);
        return json(
          schemaResult(await this.service.load(occurrenceId, config, source), config, ask),
        );
      }
      if (tool !== "graphql.query" && tool !== "graphql.mutate") throw new Error("Unknown handler");
      const result = await this.query(
        occurrenceId,
        config,
        session,
        (input ?? {}) as QueryAsk,
        tool === "graphql.mutate",
      );
      await this.refresh(occurrenceId, scope, config);
      return json(result);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return json(refusal(error.message));
    }
  }

  private async query(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    ask: QueryAsk,
    mutate: boolean,
  ): Promise<Result> {
    const loaded = await this.service.tryLoad(occurrenceId, config, session.extra, ask.source);
    const prepared = prepare(
      loaded.ok ? loaded.loaded.schema : undefined,
      ask.query ?? "",
      ask.variables ?? "",
      ask.operationName ?? "",
    );
    const source = loaded.ok ? loaded.loaded.source.name : "";
    Object.assign(session, {
      query: prepared.query,
      variables: prepared.variables,
      operation: prepared.name,
      confirm: false,
      checked: prepared,
    });
    const wrong = wrongTool(prepared, mutate);
    if (wrong) throw wrong;
    if (prepared.findings.length > 0 || prepared.kind === undefined)
      return queryResult(prepared, undefined, source, "");
    const outcome = await this.service.send(occurrenceId, config, prepared);
    Object.assign(session, {
      outcome,
      outcomeTitle: `${prepared.kind} ${prepared.name}`.trim(),
      checked: undefined,
    });
    return queryResult(
      prepared,
      outcome,
      source,
      loaded.ok ? "" : `Not checked against a schema: ${clip(loaded.reason, 200)}`,
    );
  }

  /** The panel's data: sources, the schema (or why there is none), the history. */
  private async view(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    session: Session,
  ): Promise<View> {
    const sources = this.service.library.list(config, session.extra);
    let loaded: Schema | undefined;
    const wanted = sources.find((source) => source.name === session.source) ?? sources[0];
    if (wanted) {
      const key = JSON.stringify([wanted.name, scope.configRevision]);
      const failed = this.failures.get(key);
      loaded =
        failed === undefined
          ? await this.service.tryLoad(occurrenceId, config, session.extra, wanted.name)
          : { ok: false, reason: failed };
      if (!loaded.ok) this.failures.set(key, loaded.reason);
      else session.source = wanted.name;
    }
    return {
      sources,
      loaded: loaded?.ok ? loaded.loaded : undefined,
      problem: loaded === undefined ? await this.noSchema(config) : loaded.ok ? "" : loaded.reason,
      session,
      history: this.service.history.list(),
      endpoint: endpointOf(config),
      operations: operationNames(session.query),
    };
  }
  private async noSchema(config: Configuration): Promise<string> {
    try {
      this.service.pick(config, [], undefined);
      return "";
    } catch (error) {
      return error instanceof Refusal ? error.message : String(error);
    }
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const view = await this.view(occurrenceId, scope, config, session);
    const draw = (scale: number) => panelChildren(view, config, this.publisher.drawn, scale);
    let scale = 1;
    let children = draw(scale);
    while (Buffer.byteLength(JSON.stringify(children)) > FRAME && scale < 16) {
      scale *= 2;
      children = draw(scale);
    }
    await this.publisher.panel(occurrenceId, scope, children, summaryText(view));
  }

  /** A tool call changed what the panel tells: redraw it when the person has it open. */
  private async refresh(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    if (!this.session(scope).opened) return;
    await this.show(occurrenceId, scope, config).catch(
      (error: unknown) =>
        void process.stderr.write(`graphql: panel: ${String(error).slice(0, 300)}\n`),
    );
  }

  /** `/gql [type name | schema file path | text to search for]`. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 300)
    )
      throw new Error("Use /gql [type name, schema file or text to search for]");
    const config = await this.service.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    session.notice = "";
    const said = typeof argument === "string" ? argument.trim() : "";
    if (said !== "") await this.say(occurrenceId, config, session, said);
    await this.show(occurrenceId, scope, config);
    return { status: "shown" };
  }

  private async say(occurrenceId: string, config: Configuration, session: Session, said: string) {
    if (SCHEMA_FILE.test(said)) {
      try {
        const { rel } = inside(this.service.library.workspace, said);
        if (!session.extra.includes(rel) && session.extra.length < 8) session.extra.push(rel);
        Object.assign(session, {
          source: rel,
          type: undefined,
          field: undefined,
          filter: "",
          offset: 0,
        });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        session.notice = error.message;
      }
      return;
    }
    const loaded = await this.service.tryLoad(occurrenceId, config, session.extra, session.source);
    const type = loaded.ok ? findType(loaded.loaded.schema, said) : undefined;
    if (type)
      Object.assign(session, { type: type.name, field: undefined, fieldOffset: 0, filter: "" });
    else Object.assign(session, { filter: said, offset: 0 });
  }

  /** A press, a choice or typed text in the panel. */
  async action(params: Params) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.service.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.opened = true;
    session.notice = "";
    try {
      await this.actions.apply(occurrenceId, config, session, nodeId, value);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
      session.confirm = false;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
