import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clipLine,
} from "@synthryn/sypi/sdk/host";
import {
  ADDRESS_CONTRIBUTION_ID,
  ADDRESS_LIST_CONTRIBUTION_ID,
  addressRequest,
} from "@synthryn/sypi/sdk/addresses";
import { listAddress, readAddress } from "./address.ts";
import { Gitlab, GitlabError } from "./api.ts";
import { UNCONNECTED, type Configuration } from "./config.ts";
import { navigate, reload } from "./actions.ts";
import { USAGE, words } from "./command.ts";
import { COMMAND, VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { currentBranch, originProject, runGit } from "./git.ts";
import { coverage, Host } from "./host.ts";
import { record } from "./models.ts";
import {
  COMPOSE_BYTES,
  IDLE,
  TOO_LONG,
  interactionsOf,
  panelChildren,
  type Drawn,
} from "./panel.ts";
import { loadItem, loadList, loadPipeline } from "./read.ts";
import type { Opened, Session, WriteOutcome } from "./session.ts";
import { projectOf, readTool, str, type Args } from "./tools.ts";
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
    private readonly environment: {
      workspace: string;
      /** Runs git in the workspace; the real one unless a test stands in. */
      git?: (argv: readonly string[]) => Promise<{ ok: boolean; text: string }>;
    },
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
        what: "merge_request",
        list: undefined,
        opened: undefined,
        compose: "",
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Gitlab {
    return new Gitlab((request) => this.host.send(occurrenceId, config, request));
  }
  private origin(config: Configuration): string | undefined {
    return originProject(this.environment.workspace, config.baseUrl);
  }

  /** One publication at a time: each needs the revision the last one made. */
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
      project: session.project,
      what: session.what,
      opened: session.opened,
      compose: session.compose,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        preview: entry.staged.preview,
      })),
      drawn: this.drawn,
      config,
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
      throw new GitlabError(`presentation.publish: ${result.status}`);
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
    config: Configuration,
    id: string | undefined,
  ) {
    try {
      await this.publish(occurrenceId, scope, session, config);
    } catch (error) {
      if (id === undefined) throw error;
      // An earlier panel may have shown it already: then it was answered, and may have been sent.
      if (!session.pending.delete(id)) return;
      throw new GitlabError(`${TOO_LONG} (${String(error)})`);
    }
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

  private put(session: Session, project: string, opened: Opened) {
    session.project = project;
    session.notice = "";
    session.compose = "";
    session.opened = opened;
    if (opened.kind === "list") {
      session.list = opened;
      session.what = opened.what;
    } else if (opened.kind === "item") session.what = opened.item.kind;
    else session.what = "pipeline";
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
    if (handlerId === ADDRESS_CONTRIBUTION_ID)
      return { text: await readAddress(addressRequest(input), api, config, this.origin(config)) };
    if (handlerId === ADDRESS_LIST_CONTRIBUTION_ID) return listAddress(config, this.origin(config));
    if (handlerId !== "gitlab_read") throw new Error("Unknown handler");
    const result = await readTool(args, api, config, this.origin(config));
    const session = this.session(scope);
    this.put(session, result.project, result.opened);
    await this.show(occurrenceId, scope, session, config);
    return result.output;
  }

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
        throw new GitlabError(
          "GitLab is not connected. Run the palette action “Connect an HTTP API” (https://gitlab.com/api/v4 or your server's /api/v4, a personal access token, scheme Bearer).",
        );
      const api = this.api(occurrenceId, config);
      const { what, filter, project, iid } = words(typeof said === "string" ? said : "");
      const where = projectOf(project || session.project, config, this.origin(config));
      const kind = what ?? session.what;
      if (iid > 0)
        this.put(
          session,
          where,
          kind === "pipeline"
            ? await loadPipeline(api, where, iid)
            : await loadItem(api, config, where, kind, iid),
        );
      else this.put(session, where, await loadList(api, where, kind, filter, config.panelRows));
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, session, config ?? UNCONNECTED);
    return { status: clipLine(session.notice || "shown", 256) };
  }

  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Gitlab,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const project = projectOf(str(args, "project"), config, this.origin(config));
    const { workspace } = this.environment;
    const staged = await describeWrite(tool, args, api, project, config.baseUrl, {
      branch: currentBranch(workspace),
      origin: () => this.origin(config),
      git:
        this.environment.git ?? ((argv) => runGit(argv, workspace, config.timeoutSeconds * 1000)),
    });
    this.covered(config);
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
  private covered(config: Configuration) {
    if (!Host.destination(config, "POST", `${config.baseUrl}/projects/`))
      throw new GitlabError(coverage(config, "POST"));
  }
  /** A card the panel proposes itself, by its id; it replaces the panel's earlier one, and no tool call waits on it. */
  private propose(session: Session, config: Configuration, staged: Staged): string {
    this.covered(config);
    for (const [id, entry] of session.pending) if (!entry.decide) session.pending.delete(id);
    const id = `w${++this.serial}`;
    session.pending.set(id, { staged, config, decide: undefined });
    session.notice = "";
    return id;
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      value.kind === "input" &&
      (nodeId !== "compose" || Buffer.byteLength(value.text) > COMPOSE_BYTES)
    )
      throw new Error("Unsupported GitLab field");
    if (value.kind !== "input" && value.kind !== "press")
      throw new Error("Unsupported GitLab action");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    let settle: (() => void) | undefined;
    let card: string | undefined;
    try {
      if (value.kind === "input") card = await this.comment(session, api, config, value.text);
      else {
        const done = await this.pressed(session, api, config, nodeId);
        if (typeof done === "string") card = done;
        else settle = done;
      }
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publishCard(occurrenceId, scope, session, config, card);
    } catch (error) {
      // The text goes back to where the card took it from.
      if (card !== undefined && value.kind === "input") session.compose = value.text;
      throw error;
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clipLine(session.notice || "ok", 256) };
  }

  /** A refusal leaves the text in the field. */
  private async comment(session: Session, api: Gitlab, config: Configuration, body: string) {
    const shown = session.opened;
    if (shown?.kind !== "item") throw new GitlabError("Open a merge request or an issue first.");
    session.compose = body;
    const { item } = shown;
    const card = this.propose(
      session,
      config,
      await describeComment(api, session.project, item.kind, item.iid, body, config.baseUrl),
    );
    session.compose = "";
    return card;
  }

  /** What a press did: the id of the card it proposed, or what releases the tool call it answered. */
  private async pressed(
    session: Session,
    api: Gitlab,
    config: Configuration,
    nodeId: string,
  ): Promise<(() => void) | string | undefined> {
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    if (approval?.[2])
      return this.decide(api, config, session, approval[1] === "approve", approval[2]);
    const next = await navigate(session, api, config, nodeId);
    if (typeof next === "string") session.notice = next;
    else if ("run" in next) return this.propose(session, config, next);
    else this.put(session, session.project, next);
    return undefined;
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    api: Gitlab,
    config: Configuration,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new GitlabError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        outcome = { status: "posted", message: await pending.staged.run(api) };
        // What the panel shows of an open item or pipeline is stale after a change to it.
        const shown = session.opened;
        if (shown && shown.kind !== "list") {
          try {
            session.opened = await reload(api, config, session);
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
  void process.stderr.write(`gitlab: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new GitlabError("Invalid input");
  return input as Args;
}
