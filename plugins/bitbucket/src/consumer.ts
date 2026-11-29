import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { Bitbucket, BitbucketError } from "./api.ts";
import type { Configuration } from "./config.ts";
import { navigate, reload } from "./actions.ts";
import { USAGE, words } from "./command.ts";
import { COMMAND, VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { originProject } from "./git.ts";
import { coverage, Host } from "./host.ts";
import { clip, record } from "./models.ts";
import { COMPOSE_BYTES, IDLE, interactionsOf, panelChildren, type Drawn } from "./panel.ts";
import { loadList, loadPipeline, loadPull, type Target } from "./read.ts";
import type { Opened, Session, WriteOutcome } from "./session.ts";
import { readTool, str, targetOf, type Args } from "./tools.ts";
import { WRITES, describeComment, describeWrite, type Staged } from "./writes.ts";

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
    private readonly environment: { workspace: string },
  ) {}

  private get instance(): PluginHostInstance {
    return this.host.instance;
  }
  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        notice: "",
        repo: "",
        workspace: "",
        what: "pull_request",
        list: undefined,
        opened: undefined,
        compose: "",
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Bitbucket {
    return new Bitbucket(
      (request) => this.host.send(occurrenceId, config, request),
      config.baseUrl,
    );
  }
  /** The checkout's own repository, when its origin is on this Bitbucket. */
  private origin(config: Configuration): string | undefined {
    return originProject(this.environment.workspace, config.baseUrl);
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
      repo: session.repo,
      workspace: session.workspace,
      what: session.what,
      opened: session.opened,
      compose: session.compose,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        request: entry.staged.request,
        preview: entry.staged.preview,
      })),
      drawn: this.drawn,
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
      throw new BitbucketError(`presentation.publish: ${result.status}`);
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
  private put(session: Session, at: Target, opened: Opened) {
    session.repo = at.repo;
    session.workspace = at.workspace;
    session.notice = "";
    session.compose = "";
    session.opened = opened;
    if (opened.kind === "list") {
      session.list = opened;
      session.what = opened.what;
    } else session.what = opened.kind === "pull" ? "pull_request" : "pipeline";
  }

  /** Runs a tool or the /bitbucket command; the host has already admitted this occurrence. */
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
    if (handlerId !== "bitbucket_read") throw new Error("Unknown handler");
    const result = await readTool(args, api, config, this.origin(config));
    const session = this.session(scope);
    this.put(session, result.target, result.opened);
    await this.show(occurrenceId, scope, session, config);
    return result.output as Json;
  }

  /** `/bitbucket [repos|prs|pipelines] [state] [workspace/repo] [#12|number]`: words in any order. */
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
      if (!config)
        throw new BitbucketError(
          "Bitbucket is not connected. Run the palette action “Connect an HTTP API” (https://api.bitbucket.org/2.0, scheme basic, your username and an app password or API token).",
        );
      const api = this.api(occurrenceId, config);
      const { what, filter, repo, id } = words(typeof said === "string" ? said : "");
      const kind = what ?? session.what;
      const at = targetOf(
        { repo: repo || session.repo, workspace: repo ? undefined : session.workspace },
        config,
        this.origin(config),
        kind !== "repository",
      );
      if (id > 0)
        this.put(
          session,
          at,
          kind === "pipeline"
            ? await loadPipeline(api, at.repo, id)
            : await loadPull(api, config, at.repo, id),
        );
      else this.put(session, at, await loadList(api, at, kind, filter, config.panelRows));
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    if (config) await this.publish(occurrenceId, scope, session, config);
    return { status: clip(session.notice || "shown", 256) };
  }

  /** Nothing leaves this process from bitbucket_update until the user presses Send. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    args: Args,
    api: Bitbucket,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const { repo } = targetOf({ repo: str(args, "repo") }, config, this.origin(config), true);
    const staged = await describeWrite(args, api, repo, config.baseUrl);
    this.covered(config, staged);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Send triggers. Nothing is sent unless Send is pressed before the deadline.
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
      request: clip(staged.request, 512),
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }
  /** A proposal no destination covers is refused up front, not after the user pressed Send. */
  private covered(config: Configuration, staged: Staged) {
    const method = staged.request.split(" ")[0] ?? "POST";
    if (!Host.destination(config, method as "POST", `${config.baseUrl}/repositories/`))
      throw new BitbucketError(coverage(config, method));
  }
  /** A card the panel proposes itself; it replaces the panel's earlier one, and no tool call waits on it. */
  private propose(session: Session, config: Configuration, staged: Staged) {
    this.covered(config, staged);
    for (const [id, entry] of session.pending) if (!entry.decide) session.pending.delete(id);
    session.pending.set(`w${++this.serial}`, { staged, config, decide: undefined });
    session.notice = "";
  }

  /** A press or the comment field in the panel. Send sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      value.kind === "input" &&
      (nodeId !== "compose" || Buffer.byteLength(value.text) > COMPOSE_BYTES)
    )
      throw new Error("Unsupported Bitbucket field");
    if (value.kind !== "input" && value.kind !== "press")
      throw new Error("Unsupported Bitbucket action");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    let settle: (() => void) | undefined;
    try {
      if (value.kind === "input") await this.comment(session, api, config, value.text);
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

  /** The comment field, submitted: staged on the open pull request; a refusal leaves the text in the field. */
  private async comment(session: Session, api: Bitbucket, config: Configuration, body: string) {
    const shown = session.opened;
    if (shown?.kind !== "pull") throw new BitbucketError("Open a pull request first.");
    session.compose = body;
    this.propose(
      session,
      config,
      await describeComment(api, session.repo, shown.pull.id, body, config.baseUrl),
    );
    // The text is now on the card.
    session.compose = "";
  }

  private async pressed(
    session: Session,
    api: Bitbucket,
    config: Configuration,
    nodeId: string,
  ): Promise<(() => void) | undefined> {
    const sending = /^(send|discard)-(w\d+)$/u.exec(nodeId);
    if (sending?.[2]) return this.decide(api, config, session, sending[1] === "send", sending[2]);
    const next = await navigate(session, api, config, nodeId, config.baseUrl);
    if (typeof next === "string") session.notice = next;
    else if ("run" in next) this.propose(session, config, next);
    else this.put(session, session, next);
    return undefined;
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    api: Bitbucket,
    config: Configuration,
    session: Session,
    send: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new BitbucketError("Nothing to send.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!send)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        outcome = { status: "sent", message: await pending.staged.run(api) };
        // What the panel shows of an open pull request or pipeline is stale after a change to it.
        const shown = session.opened;
        if (shown && shown.kind !== "list") {
          const fresh = await reload(api, config, session).catch(() => undefined);
          if (fresh) session.opened = fresh;
        }
      } catch (error) {
        outcome = {
          status: "failed",
          message: `Not confirmed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const label = {
      sent: "Done",
      discarded: "Discarded",
      failed: "Not confirmed",
      expired: "Expired",
    }[outcome.status];
    session.notice = `${label}: ${pending.staged.action} (${outcome.message})`;
    return () => pending.decide?.(outcome);
  }
}

const report = (error: unknown) =>
  void process.stderr.write(`bitbucket: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new BitbucketError("Invalid input");
  return input as Args;
}
