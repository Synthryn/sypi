import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "@synthryn/sypi/sdk/contributions";
import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clip,
  plural,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { readStatement } from "./classify.ts";
import { configuration, pick, type Configuration, type Connection } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { findTable, quoteName, type TableInfo } from "./engine.ts";
import { open } from "./engines.ts";
import { interactionsOf, panelChildren, type Grid, type View } from "./panel.ts";
import { execute, query, schema, type Call } from "./tools.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  connection: string | undefined;
  tables: readonly TableInfo[] | undefined;
  table: string | undefined;
  sql: string;
  offset: number;
  notice: string;
}

export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly configs = new Map<string, Configuration>();
  private readonly sessions = new Map<string, Session>();

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
  ) {}

  /** The package settings admitted for the occurrence, read once per configuration revision. */
  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.configs.size > 16) this.configs.clear();
    this.configs.set(scope.configRevision, config);
    return config;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        connection: undefined,
        tables: undefined,
        table: undefined,
        sql: "",
        offset: 0,
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  /** The panel's content for the session's chosen connection; a failure becomes text, not an exception. */
  /** The password the person entered for `connection` in Settings; the host masks it in everything we publish. */
  private secret(occurrenceId: string) {
    return async (connection: Connection) => {
      const value = (await this.effect(occurrenceId, {
        kind: "secret.read",
        secretId: "password",
        name: connection.id,
      })) as { secret: string | null };
      return value.secret ?? undefined;
    };
  }

  private async build(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    signal?: AbortSignal,
  ): Promise<View> {
    const base = {
      notice: session.notice,
      connections: config.connections.map((entry) => ({
        id: entry.id,
        label: `${entry.id} (${entry.kind})`,
        selected: entry.id === session.connection,
      })),
      tables: [],
      hiddenTables: 0,
      table: undefined,
      sql: session.sql,
      result: undefined,
    };
    if (config.connections.length === 0)
      return {
        ...base,
        tablesNote:
          "No database is connected. Add a connection under Settings → Plugins → Package settings.",
      };
    let connection;
    try {
      connection = pick(config, session.connection);
    } catch (error) {
      return { ...base, tablesNote: (error as Error).message };
    }
    const secret = connection.passwordSecret
      ? await this.secret(occurrenceId)(connection)
      : undefined;
    const engine = open({
      config,
      connection,
      workspace: this.workspace,
      ...(secret === undefined ? {} : { secret }),
    });
    const view: { -readonly [K in keyof View]: View[K] } = {
      ...base,
      connections: base.connections.map((entry) => ({
        ...entry,
        selected: entry.id === connection.id,
      })),
      tablesNote: "",
    };
    try {
      session.tables ??= await engine.tables(signal);
      const shown = session.tables.slice(0, config.tablesShown);
      view.tables = shown;
      view.hiddenTables = session.tables.length - shown.length;
      if (session.tables.length === 0) view.tablesNote = "The database has no tables.";
      const chosen =
        session.table === undefined ? undefined : findTable(session.tables, session.table);
      if (chosen) {
        const detail = await engine.detail(chosen.name, signal);
        const preview = await engine.read(
          `SELECT * FROM ${quoteName(connection.kind, chosen.name)}`,
          {
            offset: 0,
            limit: config.previewRows,
            signal,
          },
        );
        view.table = {
          name: chosen.name,
          facts: [
            plural(detail.columns.length, "column"),
            ...detail.columns.map(
              (column) =>
                `  ${column.name} ${column.type}${column.key === "" ? "" : " PK"}${column.nullable ? "" : " not null"}`,
            ),
            ...detail.extras.map(([key, value]) => `${key}: ${value}`),
          ].join("\n"),
          preview: grid(preview.columns, preview.rows, config),
        };
      }
      if (session.sql !== "") {
        const limit = config.panelRows;
        const page = await engine.read(readStatement(session.sql, connection.kind).sql, {
          offset: session.offset,
          limit,
          signal,
        });
        view.result = {
          grid: grid(page.columns, page.rows, config),
          head:
            page.rows.length === 0
              ? "No rows"
              : `Rows ${session.offset + 1}-${session.offset + page.rows.length}`,
          first: session.offset === 0,
          more: page.more,
        };
      }
    } catch (error) {
      view.notice = clip(
        `${view.notice ? `${view.notice}\n` : ""}${error instanceof Error ? error.message : String(error)}`,
        600,
      );
    }
    return view;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    signal?: AbortSignal,
  ) {
    const session = this.session(scope);
    const children = panelChildren(await this.build(occurrenceId, config, session, signal));
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: {
          kind: "text",
          text: (session.notice === "" ? IDLE : session.notice).slice(0, 1024),
        },
        root: { ...root, children },
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** A model tool call: db.schema, db.query or db.execute. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    signal: AbortSignal | undefined,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const call: Call = {
      config,
      workspace: this.workspace,
      signal,
      secret: this.secret(occurrenceId),
    };
    const run = { "db.schema": schema, "db.query": query, "db.execute": execute }[tool];
    if (!run) throw new Error("Unknown handler");
    const card = await run(call, input);
    if (tool === "db.execute") this.session(scope).tables = undefined;
    return toHostJson(card);
  }

  /** `/db`: the panel; `/db <connection>` switches to it; `/db <read statement>` runs it. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 2000)
    )
      throw new Error("Use /db, /db <connection> or /db <read statement>");
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    if (config.connections.some((entry) => entry.id === said)) this.choose(session, said);
    else if (said !== "") {
      session.sql = said;
      session.offset = 0;
    }
    await this.publish(occurrenceId, scope, config);
    return { status: "shown" };
  }

  private choose(session: Session, id: string) {
    session.connection = id;
    session.tables = undefined;
    session.table = undefined;
    session.sql = "";
    session.offset = 0;
  }

  /** A press or a typed query in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    if (value.kind === "input" && nodeId === "sql") {
      session.sql = value.text.trim().slice(0, 2000);
      session.offset = 0;
    } else if (value.kind !== "press") session.notice = "That action is not supported.";
    else if (verb === "refresh") session.tables = undefined;
    else if (verb === "use" && config.connections.some((entry) => entry.id === rest))
      this.choose(session, rest);
    else if (verb === "table") session.table = session.tables?.[Number(rest)]?.name;
    else if (nodeId === "page:next") session.offset += config.panelRows;
    else if (nodeId === "page:prev")
      session.offset = Math.max(0, session.offset - config.panelRows);
    else session.notice = "That action is no longer available.";
    await this.publish(occurrenceId, scope, config);
    return { status: clip(session.notice || "ok", 256) };
  }
}

function grid(
  columns: readonly string[],
  rows: readonly (readonly (string | null)[])[],
  config: Configuration,
): Grid {
  return {
    columns: columns.map((name) => name.replaceAll(/[\r\n\t]+/gu, " ")),
    rows: rows.map((row) =>
      row.map((cell) => (cell === null ? config.nullText : cell.replaceAll(/[\r\n\t]+/gu, "↵"))),
    ),
  };
}
