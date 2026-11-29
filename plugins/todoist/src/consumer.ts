import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { Todoist, TodoistError } from "./api.ts";
import { SETUP, type Configuration } from "./config.ts";
import { navigate, reload } from "./actions.ts";
import { USAGE, words } from "./command.ts";
import { COMMAND, VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { coverage, Host } from "./host.ts";
import { clip, record } from "./models.ts";
import { FIELD_BYTES, FIELDS, IDLE, interactionsOf, panelChildren, type Drawn } from "./panel.ts";
import { opening, submitted } from "./intent.ts";
import type { Opened, Session, WriteOutcome } from "./session.ts";
import { readTool } from "./tools.ts";
import { WRITES, describeWrite, type Args, type Staged } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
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
    private readonly clock: () => number = Date.now,
  ) {}

  private get instance(): PluginHostInstance {
    return this.host.instance;
  }
  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        notice: "",
        list: undefined,
        drill: undefined,
        opened: undefined,
        compose: "",
        quickDue: "",
        completed: [],
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Todoist {
    return new Todoist(
      (request) => this.host.send(occurrenceId, config, request),
      config.upcomingDays,
    );
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    const children = panelChildren({
      notice: session.notice,
      opened: session.opened,
      compose: session.compose,
      quickDue: session.quickDue,
      completed: session.completed,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        preview: entry.staged.preview,
      })),
      drawn: this.drawn,
      now: this.clock(),
      config,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery = viewDelivery(this.instance, scope, VIEW, {
      requiredInteractions: interactionsOf(children),
      fallback: { kind: "text", text: clip(session.notice || IDLE, 1024) },
      root: { ...root, children } as never,
    });
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    if (result.status !== "completed")
      throw new TodoistError(`presentation.publish: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /** The panel is a convenience: a failure to draw it never fails the tool that asked. */
  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    await this.publish(occurrenceId, scope, session, config).catch(report);
  }

  /** Puts what was read in the panel. */
  private put(session: Session, opened: Opened) {
    session.notice = "";
    session.compose = "";
    session.opened = opened;
    if (
      opened.kind === "tasks" &&
      (opened.source.kind === "project" || opened.source.kind === "label")
    )
      session.drill = opened;
    else if (opened.kind !== "task") {
      session.list = opened;
      session.drill = undefined;
    }
  }

  /** Runs a tool or the /todoist command; the host has already admitted this occurrence. */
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
    if (handlerId !== "todoist_read") throw new Error("Unknown handler");
    const result = await readTool(args, api, config, this.clock());
    const session = this.session(scope);
    this.put(session, result.opened);
    await this.show(occurrenceId, scope, session, config);
    return result.output as Json;
  }

  /** `/todoist [tasks|projects|project <id>|<task id>|#number]`. */
  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<Json> {
    const said = record(record(input)["arguments"])["text"];
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 2000))
      throw new Error(USAGE);
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    try {
      if (!config) throw new TodoistError(SETUP);
      const api = this.api(occurrenceId, config);
      const named = words(typeof said === "string" ? said : "");
      this.put(session, await opening(session, api, config, named));
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    if (config) await this.publish(occurrenceId, scope, session, config);
    return { status: clip(session.notice || "shown", 256) };
  }
  /** Nothing leaves this process from todoist_update until the user presses Approve. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Todoist,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(tool, args, api, config.baseUrl);
    this.covered(config);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Approve triggers. Nothing is sent unless Approve is pressed before the deadline.
    const decision = Promise.withResolvers<WriteOutcome>();
    session.pending.set(id, { staged, config, decide: decision.resolve });
    await this.publish(occurrenceId, scope, session, config);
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
      action: clip(staged.action, 128),
      target: clip(staged.target, 512),
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }
  /** A proposal no destination covers is refused up front, not after the user pressed Approve. */
  private covered(config: Configuration) {
    if (!Host.destination(config, "POST", `${config.baseUrl}/tasks/`))
      throw new TodoistError(coverage(config, "POST"));
  }
  /** A card the panel proposes itself; it replaces the panel's earlier one, and no tool call waits on it. */
  private propose(session: Session, config: Configuration, staged: Staged) {
    this.covered(config);
    for (const [id, entry] of session.pending) if (!entry.decide) session.pending.delete(id);
    session.pending.set(`w${++this.serial}`, { staged, config, decide: undefined });
    session.notice = "";
  }

  /** A press or the note field in the panel. Approve sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      value.kind === "input" &&
      (!FIELDS.includes(nodeId) || Buffer.byteLength(value.text) > FIELD_BYTES)
    )
      throw new Error("Unsupported Todoist field");
    if (value.kind !== "input" && value.kind !== "press")
      throw new Error("Unsupported Todoist action");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    let settle: (() => void) | undefined;
    try {
      if (value.kind === "input") await this.typed(session, api, config, nodeId, value.text);
      else settle = await this.pressed(session, api, config, nodeId);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publish(occurrenceId, scope, session, config);
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clip(session.notice || "ok", 256) };
  }

  /** A field, submitted: a card for a new task, a comment or an edit; a refusal leaves the text in the field. */
  private async typed(
    session: Session,
    api: Todoist,
    config: Configuration,
    field: string,
    body: string,
  ) {
    const staged = await submitted(session, api, config, field, body);
    if (!staged) return;
    this.propose(session, config, staged);
    // The text and the due date are now on the card.
    session.compose = "";
    if (field === "compose" && session.opened?.kind === "tasks") session.quickDue = "";
  }

  private async pressed(
    session: Session,
    api: Todoist,
    config: Configuration,
    nodeId: string,
  ): Promise<(() => void) | undefined> {
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    if (approval?.[2])
      return this.decide(api, config, session, approval[1] === "approve", approval[2]);
    const next = await navigate(session, api, config, nodeId, config.baseUrl);
    if (typeof next === "string") session.notice = next;
    else if ("run" in next) this.propose(session, config, next);
    else this.put(session, next);
    return undefined;
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    api: Todoist,
    config: Configuration,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new TodoistError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        outcome = { status: "posted", message: await pending.staged.run(api) };
        const { finished } = pending.staged;
        if (finished)
          session.completed = [
            ...(finished.completed ? [{ id: finished.id, content: finished.content }] : []),
            ...session.completed.filter((one) => one.id !== finished.id),
          ].slice(0, 5);
        // What the panel shows is stale after a change: it is read again. A completed task is no longer served
        // by id, so the list it was on is shown instead.
        const again = finished?.completed ? (session.drill ?? session.list) : session.opened;
        const fresh = session.opened
          ? await reload(api, config, again).catch(() => undefined)
          : undefined;
        if (fresh?.kind === "task") {
          session.list = undefined;
          session.drill = undefined;
        }
        if (fresh) this.put(session, fresh);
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
  void process.stderr.write(`todoist: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TodoistError("Invalid input");
  return input as Args;
}
