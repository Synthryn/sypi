import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clipLine,
} from "@synthryn/sypi/sdk/host";
import { Notion, NotionError } from "./api.ts";
import type { Configuration } from "./config.ts";
import { COMMAND, VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { coverage, Host } from "./host.ts";
import { idOf, record } from "./models.ts";
import { IDLE, fit, TOO_LONG, interactionsOf, panelChildren, parts, type Drawn } from "./panel.ts";
import { addToDraft, navigate, startCreate, typed } from "./actions.ts";
import { load, readDatabase, type Doc } from "./read.ts";
import type { Session, WriteOutcome } from "./session.ts";
import { WRITES, describeAppend, describeCreate, describeWrite, type Staged } from "./writes.ts";
import { readTool, searchTool, type Args } from "./tools.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const USAGE =
  "Use /notion, /notion <words>, /notion <page link>, /notion db <link> <property>=<value> or /notion new <title>";
type Json = PluginHostJson;

export class Consumer {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private serial = 0;
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly drawn: Drawn,
  ) {}

  private get instance(): PluginHostInstance {
    return this.host.instance;
  }
  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        notice: "",
        query: "",
        hits: undefined,
        opened: undefined,
        compose: undefined,
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Notion {
    return new Notion((request) => this.host.send(occurrenceId, config, request));
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration | null,
  ) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration | null,
  ) {
    const children = panelChildren({
      notice: session.notice,
      query: session.query,
      hits: session.hits,
      opened: session.opened,
      compose: session.compose,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        preview: entry.staged.preview,
      })),
      drawn: this.drawn,
      canCreate: (config?.parent ?? "") !== "",
      connected: config !== null,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery = viewDelivery(this.instance, scope, VIEW, {
      requiredInteractions: interactionsOf(children),
      fallback: { kind: "text", text: clipLine(session.notice || IDLE, 1024) },
      root: { ...root, children },
    });
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    if (result.status !== "completed")
      throw new NotionError(`presentation.publish: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /**
   * The panel with the card `id` in it. A card the host did not show is dropped: a later panel would
   * bring it up, and Post would send it, after the call was reported as failed.
   */
  private async publishCard(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration | null,
    id: string | undefined,
  ) {
    try {
      await this.publish(occurrenceId, scope, session, config);
    } catch (error) {
      if (id === undefined) throw error;
      // An earlier panel may have shown it already: then it was answered, and may have been sent.
      if (!session.pending.delete(id)) return;
      throw new NotionError(`${TOO_LONG} (${String(error)})`);
    }
  }
  /** The panel is a convenience: a failure to draw it never fails the tool that asked. */
  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration | null,
  ) {
    await this.publish(occurrenceId, scope, session, config).catch(report);
  }

  private open(session: Session, doc: Doc) {
    session.compose = undefined;
    session.opened =
      doc.kind === "page"
        ? { kind: "page", doc, parts: parts(doc.segments, this.drawn), part: 0 }
        : { kind: "database", doc, property: "", value: "" };
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<Json> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === COMMAND) return this.command(occurrenceId, scope, input);
    const args = toolArguments(input);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, api, config, remainingMs);
    if (handlerId === "notion_search") return (await searchTool(args, api, config)).output;
    if (handlerId !== "notion_read") throw new Error("Unknown handler");
    const result = await readTool(args, api, config);
    if (result.doc) {
      const session = this.session(scope);
      this.open(session, result.doc);
      session.notice = "";
      await this.show(occurrenceId, scope, session, config);
    }
    return result.output;
  }

  /** Words search, a link or id opens, `db` queries, `new` drafts a page; inside a draft the text is the draft's content. */
  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<Json> {
    const said = record(record(input)["arguments"])["text"];
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 20000))
      throw new Error(USAGE);
    const given = typeof said === "string" ? said.trim() : "";
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (!config)
        throw new NotionError(
          "Notion is not connected. Run the palette action “Connect an HTTP API” (https://api.notion.com, your integration token, scheme Bearer).",
        );
      const api = this.api(occurrenceId, config);
      const [first = "", second = ""] = given.split(/\s+/u);
      const tail = given.slice(first.length).trim();
      if (session.compose) {
        if (given === "cancel") session.compose = undefined;
        else if (given !== "") addToDraft(session, given);
      } else if (first === "new") startCreate(session, config, tail);
      else if (first === "db" && second) {
        const [ref = "", ...rest] = tail.split(/\s+/u);
        const filter = tail.slice(ref.length).trim();
        const cut = filter.indexOf("=");
        const found = await api.resolve(ref, "database");
        if (found.kind !== "database") throw new NotionError("That is a page, not a database.");
        const narrow =
          cut < 1
            ? undefined
            : {
                property: filter.slice(0, cut).trim(),
                op: "auto" as const,
                value: filter.slice(cut + 1).trim(),
              };
        if (rest.length > 0 && !narrow) throw new NotionError(USAGE);
        const doc = await readDatabase(api, found.doc, narrow, config.limit);
        this.open(session, doc);
        if (narrow && session.opened?.kind === "database") {
          session.opened.property = fit(narrow.property, 400);
          session.opened.value = fit(narrow.value, 400);
        }
        session.notice = "";
      } else if (first !== "" && first !== "refresh" && !tail && idOf(first)) {
        this.open(session, await load(api, config, first));
        session.notice = "";
      } else {
        const words = first === "refresh" ? "" : given;
        session.hits = (await api.search(words, undefined, config.limit)).items;
        session.query = fit(words, 400);
        session.opened = undefined;
        session.notice = "";
      }
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, session, config);
    return { status: clipLine(session.notice || "shown", 256) };
  }

  /** Nothing leaves this process from a write tool until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Notion,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(tool, args, api, config);
    this.covered(config, staged);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Post triggers. Nothing is sent unless Post is pressed before the deadline.
    const decision = Promise.withResolvers<WriteOutcome>();
    session.pending.set(id, { staged, config, decide: decision.resolve });
    await this.publishCard(occurrenceId, scope, session, config, id);
    const expiry = Promise.withResolvers<WriteOutcome>();
    const timer = setTimeout(
      () =>
        expiry.resolve({
          status: "expired",
          message: "The user did not answer in time; nothing was sent.",
        }),
      Math.max(0, remainingMs - APPROVAL_MARGIN_MS),
    );
    const outcome = await Promise.race([decision.promise, expiry.promise]);
    clearTimeout(timer);
    if (outcome.status === "expired" && session.pending.delete(id)) {
      session.notice = `Expired: ${staged.action}. Nothing was sent.`;
      await this.publish(occurrenceId, scope, session, config).catch(report);
    }
    return {
      status: outcome.status,
      action: clipLine(staged.action, 128),
      target: clipLine(staged.target, 512),
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }
  /** A proposal no destination covers is refused up front, not after the user pressed Post. */
  private covered(config: Configuration, staged: Staged) {
    for (const method of staged.methods)
      if (!Host.destination(config, method, `${config.baseUrl}/v1/`))
        throw new NotionError(coverage(config, method));
  }

  /** A press or a typed field in the panel. Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    let settle: (() => void) | undefined;
    let card: string | undefined;
    // What the last press reported is not about this one; a failure or an approval sets it again.
    session.notice = "";
    try {
      if (value.kind === "input") typed(session, nodeId, value.text);
      else if (value.kind !== "press") throw new NotionError("That action is no longer available.");
      else if (nodeId === "stage") card = await this.stageDraft(api, session, config);
      else settle = await this.pressed(session, api, config, nodeId);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publishCard(occurrenceId, scope, session, config, card);
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clipLine(session.notice || "ok", 256) };
  }

  private async pressed(
    session: Session,
    api: Notion,
    config: Configuration,
    nodeId: string,
  ): Promise<(() => void) | undefined> {
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    if (approval?.[2]) return this.decide(api, session, approval[1] === "approve", approval[2]);
    await navigate((doc) => this.open(session, doc), session, api, config, nodeId);
    return undefined;
  }

  /** The draft as an approval card, by its id; the panel's own proposals have no tool call waiting on them. */
  private async stageDraft(api: Notion, session: Session, config: Configuration) {
    const draft = session.compose;
    if (!draft) throw new NotionError("Nothing to preview.");
    const staged =
      draft.mode === "append"
        ? await describeAppend(api, draft.target?.id ?? "", draft.body)
        : await describeCreate(api, config, draft.target?.id, undefined, draft.title, draft.body);
    this.covered(config, staged);
    for (const [id, entry] of session.pending) if (!entry.decide) session.pending.delete(id);
    const id = `w${++this.serial}`;
    session.pending.set(id, { staged, config, decide: undefined });
    session.notice = "";
    return id;
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    api: Notion,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new NotionError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        outcome = { status: "posted", message: await pending.staged.run(api) };
        if (!pending.decide) session.compose = undefined;
        // What the panel shows of an opened page is stale after a change to it.
        const shown = session.opened;
        if (shown?.kind === "page") {
          try {
            this.open(session, await load(api, pending.config, shown.doc.id));
          } catch (error) {
            outcome = {
              ...outcome,
              message: `${outcome.message} The panel still shows the old version: ${error instanceof Error ? error.message : String(error)}`,
            };
          }
        }
      } catch (error) {
        outcome = {
          status: "failed",
          message: `Not confirmed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const label = {
      posted: "Done",
      discarded: "Discarded",
      failed: "Not confirmed",
      expired: "Expired",
    }[outcome.status];
    session.notice = `${label}: ${pending.staged.action} (${outcome.message})`;
    return () => pending.decide?.(outcome);
  }
}

const report = (error: unknown) =>
  void process.stderr.write(`notion: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new NotionError("Invalid input");
  return input as Args;
}
