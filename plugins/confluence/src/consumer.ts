import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clipLine,
} from "@synthryn/sypi/sdk/host";
import { Confluence, ConfluenceError } from "./api.ts";
import { SETUP, type Configuration } from "./config.ts";
import { COMMAND, VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { coverage, Host } from "./host.ts";
import { pageId, record } from "./models.ts";
import { IDLE, fit, TOO_LONG, interactionsOf, panelChildren, parts, type Drawn } from "./panel.ts";
import { addToDraft, navigate, runSearch, startCreate, typed } from "./actions.ts";
import { loadPage, type PageDoc } from "./read.ts";
import type { Session, WriteOutcome } from "./session.ts";
import { WRITES, describeAppend, describeCreate, describeWrite, type Staged } from "./writes.ts";
import { readTool, searchTool, type Args } from "./tools.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const USAGE =
  "Use /confluence, /confluence <words>, /confluence <page link>, /confluence spaces, /confluence cql <query> or /confluence new <title>";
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
        connected: true,
        query: "",
        hits: undefined,
        spaces: undefined,
        space: "",
        opened: undefined,
        compose: undefined,
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Confluence {
    return new Confluence(config.site, (request) => this.host.send(occurrenceId, config, request));
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(occurrenceId: string, scope: PluginHostScope, session: Session) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, session: Session) {
    const children = panelChildren({
      notice: session.notice,
      connected: session.connected,
      query: session.query,
      hits: session.hits,
      spaces: session.spaces,
      space: session.space,
      opened: session.opened,
      compose: session.compose,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        preview: entry.staged.preview,
      })),
      drawn: this.drawn,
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
      throw new ConfluenceError(`presentation.publish: ${result.status}`);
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
    id: string | undefined,
  ) {
    try {
      await this.publish(occurrenceId, scope, session);
    } catch (error) {
      if (id === undefined) throw error;
      // An earlier panel may have shown it already: then it was answered, and may have been sent.
      if (!session.pending.delete(id)) return;
      throw new ConfluenceError(`${TOO_LONG} (${String(error)})`);
    }
  }
  /** The panel is a convenience: a failure to draw it never fails the tool that asked. */
  private async show(occurrenceId: string, scope: PluginHostScope, session: Session) {
    await this.publish(occurrenceId, scope, session).catch(report);
  }

  private open(session: Session, doc: PageDoc) {
    session.compose = undefined;
    session.opened = { doc, parts: parts(doc.segments, this.drawn), part: 0 };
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
      return this.stage(occurrenceId, scope, args, api, config, remainingMs);
    if (handlerId === "confluence_search") return (await searchTool(args, api, config)).output;
    if (handlerId !== "confluence_read") throw new Error("Unknown handler");
    const result = await readTool(args, api, config);
    if (result.doc) {
      const session = this.session(scope);
      this.open(session, result.doc);
      session.notice = "";
      await this.show(occurrenceId, scope, session);
    }
    return result.output;
  }

  /** Words search, a link or id opens, `spaces` lists spaces, `cql` runs a query, `new` drafts a page; inside a draft the text is the draft's content. */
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
    session.connected = config !== null;
    try {
      if (!config) throw new ConfluenceError(SETUP);
      const api = this.api(occurrenceId, config);
      const first = given.split(/\s+/u)[0] ?? "";
      const tail = given.slice(first.length).trim();
      if (session.compose) {
        if (given === "cancel") session.compose = undefined;
        else if (given !== "") addToDraft(session, given);
      } else if (first === "new") startCreate(session, config, tail);
      else if (given === "spaces")
        await navigate((doc) => this.open(session, doc), session, api, config, "spaces");
      else if (first === "cql" && tail !== "") {
        session.hits = (await api.search(tail, config.limit)).items;
        session.query = fit(tail, 400);
        session.spaces = undefined;
        session.opened = undefined;
        session.notice = "";
      } else if (first !== "" && !tail && pageId(first)) {
        this.open(session, await loadPage(api, first));
        session.notice = "";
      } else {
        session.space = "";
        await runSearch(session, api, config, first === "refresh" && !tail ? "" : given);
      }
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, session);
    return { status: clipLine(session.notice || "shown", 256) };
  }

  /** Nothing leaves this process from a write tool until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    args: Args,
    api: Confluence,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(args, api, config);
    this.covered(config, staged);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Post triggers. Nothing is sent unless Post is pressed before the deadline.
    const decision = Promise.withResolvers<WriteOutcome>();
    session.pending.set(id, { staged, decide: decision.resolve });
    await this.publishCard(occurrenceId, scope, session, id);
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
      await this.publish(occurrenceId, scope, session).catch(report);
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
      if (!Host.destination(config, method, `${config.site}/wiki/`))
        throw new ConfluenceError(coverage(config, method));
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
    try {
      if (value.kind === "input") typed(session, nodeId, value.text);
      else if (value.kind !== "press")
        throw new ConfluenceError("That action is no longer available.");
      else if (nodeId === "stage") card = await this.stageDraft(api, session, config);
      else settle = await this.pressed(session, api, config, nodeId);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publishCard(occurrenceId, scope, session, card);
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clipLine(session.notice || "ok", 256) };
  }

  private async pressed(
    session: Session,
    api: Confluence,
    config: Configuration,
    nodeId: string,
  ): Promise<(() => void) | undefined> {
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    if (approval?.[2]) return this.decide(api, session, approval[1] === "approve", approval[2]);
    await navigate((doc) => this.open(session, doc), session, api, config, nodeId);
    return undefined;
  }

  /** The draft as an approval card, by its id; the panel's own proposals have no tool call waiting on them. */
  private async stageDraft(api: Confluence, session: Session, config: Configuration) {
    const draft = session.compose;
    if (!draft) throw new ConfluenceError("Nothing to preview.");
    const staged =
      draft.mode === "append"
        ? await describeAppend(api, draft.target?.id ?? "", draft.body)
        : await describeCreate(api, config, draft.space, draft.target?.id, draft.title, draft.body);
    this.covered(config, staged);
    for (const [id, entry] of session.pending) if (!entry.decide) session.pending.delete(id);
    const id = `w${++this.serial}`;
    session.pending.set(id, { staged, decide: undefined });
    session.notice = "";
    return id;
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    api: Confluence,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new ConfluenceError("Nothing to approve.");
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
        if (shown) {
          try {
            this.open(session, await loadPage(api, shown.doc.id));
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
  void process.stderr.write(`confluence: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ConfluenceError("Invalid input");
  return input as Args;
}
