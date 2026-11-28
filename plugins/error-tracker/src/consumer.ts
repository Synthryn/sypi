import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { Tracker, TrackerError } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Workspace } from "./frames.ts";
import { apiRoot, coverage, destinationFor, type Host } from "./host.ts";
import { record } from "./models.ts";
import { mine, opened } from "./overview.ts";
import { IDLE, panelChildren, type Opened, type Waiting } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import type { Drawn } from "./nodes.ts";
import type { Session, WriteOutcome } from "./session.ts";
import { clip, read, readTool, type Args } from "./tools.ts";
import { describeWrite, WRITES } from "./writes.ts";

export { IDLE } from "./panel.ts";
export const COMMAND = "errors";
/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const USAGE =
  "Use /errors, /errors PROJECT-1A (an issue) or /errors project SLUG (one project; no slug shows all)";
const NOT_CONNECTED =
  "The error tracker is not connected. Run the palette action “Connect an HTTP API”.";
type Json = PluginHostJson;

const report = (error: unknown) =>
  void process.stderr.write(`error-tracker: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new TrackerError("Invalid input");
  return input as Args;
}

/** The tools, the /errors command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();
  private serial = 0;
  constructor(
    private readonly host: Host,
    private readonly publisher: Publisher,
    private readonly workspace: Workspace | undefined,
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
        project: "",
        sections: undefined,
        opened: undefined,
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Tracker {
    return new Tracker(
      (request) => this.host.send(occurrenceId, config, request),
      apiRoot(config),
      config.organization,
    );
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    const waiting: Waiting[] = [...session.pending.entries()].map(([id, entry]) => ({
      id,
      action: entry.staged.action,
      target: entry.staged.target,
      preview: entry.staged.preview,
    }));
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren({
        notice: session.notice,
        opened: session.opened,
        sections: session.sections,
        waiting,
        config,
        drawn: this.drawn,
      }),
      session.notice || IDLE,
    );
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

  private async open(
    api: Tracker,
    config: Configuration,
    ref: string,
    environment = config.environment,
  ): Promise<Opened> {
    return opened(config, await read(api, config, this.workspace, ref, environment));
  }

  /** Runs a tool or the /errors command; the host has already admitted this occurrence. */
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
      return this.stage(occurrenceId, scope, api, config, args, remainingMs);
    const result = await readTool(handlerId, args, api, config, this.workspace);
    if (result.detail) {
      const session = this.session(scope);
      session.opened = opened(config, result.detail);
      await this.show(occurrenceId, scope, session, config);
    }
    return result.output as Json;
  }

  /** `/errors` lists unresolved issues by project; `/errors ID` opens one; `/errors project SLUG` narrows the list. */
  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<Json> {
    const said = record(record(input)["arguments"])["text"];
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 256))
      throw new Error(USAGE);
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) {
      session.notice = NOT_CONNECTED;
      return { status: session.notice };
    }
    const api = this.api(occurrenceId, config);
    const [first = "", second = ""] = (typeof said === "string" ? said : "").trim().split(/\s+/u);
    try {
      if (first === "project") {
        session.project = second === "" ? "" : (await api.resolveProject(second)).slug;
        session.sections = await mine(api, config, session.project);
        session.opened = undefined;
        session.notice = "";
      } else if (first === "" || first === "refresh") {
        session.sections = await mine(api, config, session.project);
        session.opened = undefined;
        session.notice = "";
      } else if (/^[\w-]{1,64}$/u.test(first)) {
        session.opened = await this.open(api, config, first);
        session.notice = "";
      } else throw new TrackerError(USAGE);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, session, config);
    return { status: clip(session.notice || "shown", 256) };
  }

  /** Nothing leaves this process from a write tool until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    api: Tracker,
    config: Configuration,
    args: Args,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(api, args);
    this.covered(config);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Post triggers. Nothing is sent unless Post is pressed before the deadline.
    const { promise: decided, resolve: decide } = Promise.withResolvers<WriteOutcome>();
    session.pending.set(id, { staged, config, decide });
    await this.publish(occurrenceId, scope, session, config);
    const { promise: expired, resolve: expire } = Promise.withResolvers<WriteOutcome>();
    const timer = setTimeout(
      () =>
        expire({
          status: "expired",
          message: "The user did not answer in time; nothing was sent.",
        }),
      Math.max(0, remainingMs - APPROVAL_MARGIN_MS),
    );
    const outcome = await Promise.race([decided, expired]);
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
  /** A proposal no destination covers is refused up front, not after the user pressed Post. */
  private covered(config: Configuration) {
    if (!destinationFor(config, "PUT", `${apiRoot(config)}/`))
      throw new TrackerError(coverage(config, "PUT"));
  }

  /** A press in the panel. Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (params.value.kind !== "press") throw new Error("Unsupported error tracker action");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const [kind = "", first = "", second = ""] = nodeId.split(":");
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    let settle: (() => void) | undefined;
    try {
      if (approval?.[2])
        settle = await this.decide(
          occurrenceId,
          api,
          config,
          session,
          approval[1] === "approve",
          approval[2],
        );
      else if (nodeId === "refresh") {
        session.sections = await mine(api, config, session.project);
        session.notice = "";
      } else if (nodeId === "close") session.opened = undefined;
      else if (kind === "open") {
        session.opened = await this.open(api, config, first);
        session.notice = "";
      } else if (kind === "frame")
        session.notice = await this.openFrame(occurrenceId, session, Number(first));
      else if (kind === "move") {
        const status = session.opened?.moves[Number(second)];
        if (!status || session.opened?.id !== first)
          throw new TrackerError("That action is no longer available.");
        const staged = await describeWrite(api, { issue: first, status });
        this.covered(config);
        session.pending.set(`w${++this.serial}`, { staged, config, decide: undefined });
      } else if (kind === "client")
        // The client runs these itself; one that reaches the package means that setting is off.
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else throw new TrackerError("That action is no longer available.");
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

  /** Asks the client to show a mapped frame's file in the editor pane, at the failing line. */
  private async openFrame(occurrenceId: string, session: Session, at: number): Promise<string> {
    const frame = session.opened?.open[at];
    if (!frame) throw new TrackerError("That action is no longer available.");
    const result = await this.host.effect(occurrenceId, {
      kind: "workspace.open",
      path: frame.path,
      ...(frame.line > 0 ? { line: frame.line } : {}),
    });
    return result.status === "completed" && record(result.value)["status"] === "requested"
      ? `Opened ${frame.path}:${frame.line} in the editor.`
      : `No editor is available in your client: ${frame.path}:${frame.line}`;
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    occurrenceId: string,
    api: Tracker,
    config: Configuration,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new TrackerError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const { staged } = pending;
        const done = await this.api(occurrenceId, pending.config).update(
          staged.issueId,
          staged.body,
        );
        outcome = { status: "posted", message: staged.after(done) };
        // What the panel shows is stale after a change.
        if (session.opened)
          session.opened = await this.open(api, config, session.opened.id).catch(
            () => session.opened,
          );
        if (session.sections)
          session.sections = await mine(api, config, session.project).catch(() => session.sections);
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
