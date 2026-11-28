import type { PluginHostMethodMap } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { findType, members, skeleton } from "./explore.ts";
import { Refusal } from "./host.ts";
import { neighbours, type Session } from "./panel.ts";
import { operationNames, prepare, type Prepared } from "./run.ts";
import type { Service } from "./service.ts";

export type Params = PluginHostMethodMap["plugin.view.action"]["params"];

/** What the panel's buttons, fields and choices do to a session. */
export class Actions {
  constructor(
    private readonly service: Service,
    /** Why a source could not be read; a reload forgets it. */
    private readonly failures: Map<string, string>,
  ) {}

  private async check(occurrenceId: string, config: Configuration, session: Session) {
    const loaded = await this.service.tryLoad(occurrenceId, config, session.extra, session.source);
    const prepared = prepare(
      loaded.ok ? loaded.loaded.schema : undefined,
      session.query,
      session.variables,
      session.operation,
    );
    session.checked = prepared;
    return prepared;
  }

  private async run(occurrenceId: string, config: Configuration, session: Session, sure: boolean) {
    const prepared: Prepared = await this.check(occurrenceId, config, session);
    if (prepared.findings.length > 0 || prepared.kind === undefined) return;
    if (prepared.kind === "subscription")
      throw new Refusal(
        "Subscriptions need a websocket; only queries and mutations run over HTTP.",
      );
    if (!sure && (prepared.kind === "mutation" || config.confirmQueries)) {
      session.confirm = true;
      return;
    }
    session.confirm = false;
    session.outcome = await this.service.send(occurrenceId, config, prepared);
    session.outcomeTitle = `${prepared.kind} ${prepared.name}`.trim();
    session.checked = undefined;
  }

  async apply(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    nodeId: string,
    value: Params["value"],
  ) {
    const typed = value.kind === "input" ? value.text : "";
    const edited = () => Object.assign(session, { confirm: false, checked: undefined });
    if (value.kind === "press") {
      if (nodeId === "refresh") this.failures.clear();
      else if (nodeId === "reload") {
        this.failures.clear();
        const loaded = await this.service.tryLoad(
          occurrenceId,
          config,
          session.extra,
          session.source,
          true,
        );
        session.notice = loaded.ok ? "Schema loaded again." : loaded.reason;
      } else if (nodeId === "check") await this.check(occurrenceId, config, session);
      else if (nodeId === "run") await this.run(occurrenceId, config, session, false);
      else if (nodeId === "send" && session.confirm)
        await this.run(occurrenceId, config, session, true);
      else if (nodeId === "cancel") session.confirm = false;
      else if (nodeId === "goto") await this.goto(occurrenceId, config, session);
      else if (nodeId === "insert") await this.insert(occurrenceId, config, session);
      else if (nodeId === "clear-history") this.service.history.clear();
      else session.notice = "That action is no longer available.";
    } else if (value.kind === "input") {
      if (nodeId === "filter") Object.assign(session, { filter: typed.trim(), offset: 0 });
      else if (nodeId === "query") Object.assign(edited(), { query: typed });
      else if (nodeId === "variables") Object.assign(edited(), { variables: typed });
      else session.notice = "That action is no longer available.";
    } else if (value.kind === "choice")
      await this.choose(occurrenceId, config, session, nodeId, value.optionId);
    else session.notice = "Not changed: that action is not supported.";
  }

  private async schemaOf(occurrenceId: string, config: Configuration, session: Session) {
    const loaded = await this.service.tryLoad(occurrenceId, config, session.extra, session.source);
    if (!loaded.ok) throw new Refusal(loaded.reason);
    return loaded.loaded.schema;
  }

  /** Select the type the picked member returns. */
  private async goto(occurrenceId: string, config: Configuration, session: Session) {
    const schema = await this.schemaOf(occurrenceId, config, session);
    const type = session.type === undefined ? undefined : findType(schema, session.type);
    const member = type ? members(type).find((item) => item.name === session.field) : undefined;
    if (member)
      Object.assign(session, {
        type: member.target.name,
        field: undefined,
        fieldOffset: 0,
        filter: "",
      });
  }

  private async insert(occurrenceId: string, config: Configuration, session: Session) {
    const schema = await this.schemaOf(occurrenceId, config, session);
    const made =
      session.type === undefined || session.field === undefined
        ? undefined
        : skeleton(schema, session.type, session.field);
    if (!made) throw new Refusal("Pick a field of the query or mutation type first.");
    Object.assign(session, {
      query: made.query,
      variables: made.variables,
      operation: "",
      confirm: false,
      checked: undefined,
      notice: "Written into the query editor.",
    });
  }

  private async choose(
    occurrenceId: string,
    config: Configuration,
    session: Session,
    nodeId: string,
    id: string,
  ) {
    if (nodeId === "source") {
      const picked = this.service.library.list(config, session.extra)[Number(id.slice(1))];
      if (picked)
        Object.assign(session, {
          source: picked.name,
          type: undefined,
          field: undefined,
          offset: 0,
          filter: "",
        });
    } else if (nodeId === "types") {
      if (id === "prev") session.offset = Math.max(0, session.offset - config.typesShown);
      else if (id === "next") session.offset += config.typesShown;
      else Object.assign(session, { type: id, field: undefined, fieldOffset: 0 });
    } else if (nodeId === "field") {
      if (id === "fprev")
        session.fieldOffset = Math.max(0, session.fieldOffset - config.fieldsShown);
      else if (id === "fnext") session.fieldOffset += config.fieldsShown;
      else session.field = id;
    } else if (nodeId === "refs") {
      const schema = await this.schemaOf(occurrenceId, config, session);
      const type = session.type === undefined ? undefined : findType(schema, session.type);
      const next = type ? neighbours(schema, type).find((item) => item.name === id) : undefined;
      if (next) Object.assign(session, { type: next.name, field: undefined, fieldOffset: 0 });
    } else if (nodeId === "operation") {
      const name = operationNames(session.query)[Number(id.slice(1))];
      if (name !== undefined)
        Object.assign(session, { operation: name, confirm: false, checked: undefined });
    } else if (nodeId === "history") {
      const entry = this.service.history.list().find((item) => `h${item.at}` === id);
      if (entry)
        Object.assign(session, {
          query: entry.query,
          variables: entry.variables,
          operation: entry.operation,
          confirm: false,
          checked: undefined,
          notice: "Loaded from the history; Run sends it again.",
        });
    } else session.notice = "That action is no longer available.";
  }
}
