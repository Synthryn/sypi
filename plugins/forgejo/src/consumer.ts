import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { Forgejo, ForgejoError, type Repository } from "./api.ts";
import { repositoryOf, type Args, type ToolContext } from "./args.ts";
import { approvalCard, type ListKind, type Waiting } from "./cards.ts";
import { parseCommand, USAGE } from "./command.ts";
import { REPOSITORY, SETUP, type Configuration } from "./config.ts";
import { COMMAND } from "./declarations.ts";
import { currentBranch, headCommit, originRepository } from "./git.ts";
import { Host, missingWrite } from "./host.ts";
import { record } from "./models.ts";
import { clip, text, type Node } from "./nodes.ts";
import { IDLE, type Publisher } from "./publish.ts";
import { draw, listOf, openItem, openList, reload, summarize, type Screen } from "./screens.ts";
import { chip, type Chip } from "./status.ts";
import { readTool } from "./tools.ts";
import { describeWrite, WRITES, type Staged } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const NO_CLIENT_BUTTONS =
  "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";

export interface WriteOutcome {
  readonly status: "posted" | "discarded" | "failed" | "expired";
  readonly message: string;
}
interface Pending extends Waiting, Staged {
  readonly config: Configuration;
  /** Settles the waiting tool call once the user chose; a write staged by a button has none. */
  readonly decide: ((outcome: WriteOutcome) => void) | undefined;
}
/** What one session's panel holds. */
interface View {
  repository: string | undefined;
  screen: Screen | undefined;
  notice: string;
  pending: Map<string, Pending>;
}
type Params = PluginHostMethodMap["plugin.view.action"]["params"];

const toolArguments = (input: PluginHostJson): Args => {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ForgejoError("Invalid input");
  return input as Args;
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A choice made in a segmented control, or the press of the button standing in for it. */
function chosen(nodeId: string, value: Params["value"]) {
  if (value.kind === "choice") return { group: nodeId, option: value.optionId };
  const pressed = /^pick:([a-z]+):(.+)$/u.exec(nodeId);
  return pressed?.[1] && pressed[2] ? { group: pressed[1], option: pressed[2] } : undefined;
}

export class Consumer {
  private readonly views = new Map<string, View>();
  private serial = 0;
  constructor(
    private readonly host: Host,
    private readonly publisher: Publisher,
    private readonly environment: { workspace: string },
  ) {}

  private get instance(): PluginHostInstance {
    return this.host.instance;
  }
  private view(scope: PluginHostScope): View {
    let view = this.views.get(scope.sessionId);
    if (!view) {
      view = { repository: undefined, screen: undefined, notice: "", pending: new Map() };
      this.views.set(scope.sessionId, view);
    }
    return view;
  }
  private context(occurrenceId: string, config: Configuration): ToolContext {
    const { workspace } = this.environment;
    return {
      api: new Forgejo(config.baseUrl, this.host.transport(occurrenceId, config)),
      config,
      fallback: config.repository ?? originRepository(workspace, config.baseUrl),
      branch: currentBranch(workspace),
      head: headCommit(workspace),
    };
  }

  /** Draws the notice, every waiting approval and the current screen into the session panel. */
  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    view: View,
    config: Configuration | null,
  ) {
    let children: Node[] = [text("notice", view.notice || SETUP)];
    if (config) {
      const look = { config, drawn: this.publisher.drawn };
      children = [
        ...(view.notice === "" ? [] : [text("notice", clip(view.notice, 600))]),
        ...(view.repository === undefined ? [] : [text("repo", view.repository)]),
        ...[...view.pending.values()].map((entry) => approvalCard(entry, look)),
        ...(view.screen ? draw(view.screen, look) : [text("idle", IDLE)]),
      ];
    }
    const fallback = view.notice || (view.screen ? summarize(view.screen, view.repository) : IDLE);
    await this.publisher.panel(occurrenceId, scope, children, fallback);
  }

  /** Reads the checks of HEAD and shows them as the status line segment; nothing to show hides it. */
  async refreshStatus(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration | null,
  ): Promise<string> {
    let shown: Chip = { text: "", tone: "neutral" };
    if (config && config.status !== "off") {
      const { api, head, fallback } = this.context(occurrenceId, config);
      if (head && fallback && REPOSITORY.test(fallback))
        shown = chip(
          config,
          await api.checks(fallback as Repository, head).catch((error) => {
            process.stderr.write(`forgejo status: ${clip(messageOf(error), 300)}\n`);
            return null;
          }),
        );
    }
    await this.publisher.status(occurrenceId, scope, shown.text, shown.tone);
    return shown.text;
  }

  /** `run.settled`: the agent may have pushed, so the status segment reads HEAD again. */
  async observe(params: PluginHostMethodMap["plugin.observe"]["params"]) {
    const { event } = params;
    if (event.phase !== "run.settled" || event.context.kind !== "operation") return;
    const scope = event.context.scope;
    const config = await this.host.settings(params.occurrenceId, scope);
    if (config?.statusOnSettle) await this.refreshStatus(params.occurrenceId, scope, config);
  }

  /** Runs a tool or a slash command; the host has already admitted this occurrence. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === COMMAND)
      return this.command(occurrenceId, scope, record(record(input)["arguments"])["text"]);
    const args = toolArguments(input);
    const config = await this.host.required(occurrenceId, scope);
    const ctx = this.context(occurrenceId, config);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, ctx, remainingMs);
    const result = await readTool(handlerId, args, ctx);
    if (result.screen) {
      const view = this.view(scope);
      view.screen = result.screen;
      view.repository = repositoryOf(args, ctx.fallback);
      view.notice = "";
      // The panel card is a convenience; the tool result is what the model needs.
      await this.show(occurrenceId, scope, view, config).catch(() => undefined);
    }
    return result.output as PluginHostJson;
  }

  /** `/forge ...`: shows a list or an item in the panel and reads the status of HEAD. */
  private async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 512)
    )
      throw new ForgejoError(USAGE);
    const view = this.view(scope);
    view.notice = "";
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) view.notice = SETUP;
    else {
      try {
        const ask = parseCommand(typeof argument === "string" ? argument : "", config);
        if (!ask) throw new ForgejoError(USAGE);
        const ctx = this.context(occurrenceId, config);
        const repository = repositoryOf(
          { repository: ask.repository ?? view.repository ?? ctx.fallback },
          undefined,
        );
        const { show } = ask;
        if (show.kind === "status") {
          const status = await this.refreshStatus(occurrenceId, scope, config);
          view.notice = status === "" ? "No checks are reported for HEAD." : status;
        } else {
          view.screen =
            show.kind === "item"
              ? await openItem(show.item, show.id, ctx, repository)
              : await openList(show.tab, show.state, 1, ctx, repository);
          view.repository = repository;
          await this.refreshStatus(occurrenceId, scope, config);
        }
      } catch (error) {
        view.notice = messageOf(error);
      }
    }
    await this.show(occurrenceId, scope, view, config);
    return { status: view.notice || view.repository || "" };
  }

  /** The staged request, once a POST destination covers it (the panel never shows what cannot be sent). */
  private async describe(tool: string, args: Args, repository: Repository, ctx: ToolContext) {
    const staged = await describeWrite(tool, args, repository, ctx);
    if (!Host.writeDestination(ctx.config, staged.url))
      throw new ForgejoError(missingWrite(staged.url));
    return staged;
  }

  /** Writes only ever leave this process from `action`, after the user pressed Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    ctx: ToolContext,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    const repository = repositoryOf(args, ctx.fallback);
    const staged = await this.describe(tool, args, repository, ctx);
    const view = this.view(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // POST that Post triggers. Nothing is sent unless the user presses Post before the deadline.
    const decided = Promise.withResolvers<WriteOutcome>();
    view.pending.set(id, { ...staged, id, config: ctx.config, decide: decided.resolve });
    await this.show(occurrenceId, scope, view, ctx.config);
    const timer = setTimeout(
      () =>
        decided.resolve({
          status: "expired",
          message: "The user did not answer in time; nothing was sent.",
        }),
      Math.max(0, remainingMs - APPROVAL_MARGIN_MS),
    );
    const outcome = await decided.promise;
    clearTimeout(timer);
    if (outcome.status === "expired" && view.pending.delete(id)) {
      view.notice = `Expired: ${staged.action}. Nothing was sent.`;
      await this.show(occurrenceId, scope, view, ctx.config).catch(() => undefined);
    }
    return {
      status: outcome.status,
      action: staged.action,
      repository,
      target: staged.target,
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }

  /** The approval: Post sends exactly the previewed request; Discard drops it. Returns what settles a waiting tool call. */
  private async decide(
    occurrenceId: string,
    view: View,
    verb: string,
    id: string,
  ): Promise<() => void> {
    const pending = view.pending.get(id);
    if (!pending) throw new ForgejoError("That approval is no longer waiting.");
    view.pending.delete(id);
    let outcome: WriteOutcome;
    if (verb === "discard")
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const ctx = this.context(occurrenceId, pending.config);
        const done = await ctx.api.post(pending.url, pending.payload);
        outcome = {
          status: "posted",
          message: `HTTP ${done.status}${done.url ? ` ${done.url}` : ""}`,
        };
        const target = pending.next.id || done.number;
        const repository = repositoryOf({}, view.repository ?? ctx.fallback);
        // The card is a convenience: a failed reload does not undo a delivered write.
        if (target > 0)
          view.screen = await openItem(pending.next.kind, target, ctx, repository).catch(
            () => view.screen,
          );
      } catch (error) {
        outcome = { status: "failed", message: `Not confirmed: ${messageOf(error)}` };
      }
    }
    const label = {
      posted: "Done",
      discarded: "Discarded",
      failed: "Not confirmed",
      expired: "Expired",
    };
    view.notice = `${label[outcome.status]}: ${pending.action} (${outcome.message})`;
    return () => pending.decide?.(outcome);
  }

  /** A press or a choice that moves within the panel: the screen to show next, or undefined when it is not one. */
  private async navigate(
    nodeId: string,
    value: Params["value"],
    view: View,
    ctx: ToolContext,
    repository: Repository,
  ): Promise<Screen | undefined> {
    const at = view.screen;
    const choice = chosen(nodeId, value);
    if (choice?.group === "tab")
      return openList(choice.option as ListKind, "open", 1, ctx, repository);
    if (choice?.group === "state") {
      const kind = at ? listOf(at) : "pulls";
      return openList(kind === "runs" ? "pulls" : kind, choice.option, 1, ctx, repository);
    }
    if (value.kind !== "press") return undefined;
    if (nodeId === "refresh" && at) return reload(at, ctx, repository);
    if (nodeId === "back" && at) return openList(listOf(at), "open", 1, ctx, repository);
    if ((nodeId === "next" || nodeId === "prev") && at && "page" in at)
      return openList(
        at.kind,
        at.state,
        Math.max(1, at.page + (nodeId === "next" ? 1 : -1)),
        ctx,
        repository,
      );
    const open = /^open:(pull|issue|run):(\d+)$/u.exec(nodeId);
    if (open?.[1] && open[2])
      return openItem(open[1] as "pull" | "issue" | "run", Number(open[2]), ctx, repository);
    const log = /^log:(\d+)$/u.exec(nodeId);
    if (log?.[1] && at?.kind === "run")
      return openItem("run", at.data.run.id, ctx, repository, Number(log[1]));
    return undefined;
  }

  /** A press, a choice or an approval in the panel. */
  async action(params: Params): Promise<PluginHostJson> {
    const { occurrenceId, scope, nodeId, value } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const view = this.view(scope);
    const config = await this.host.required(occurrenceId, scope);
    const ctx = this.context(occurrenceId, config);
    view.notice = "";
    let settle: (() => void) | undefined;
    try {
      const repository = repositoryOf({}, view.repository ?? ctx.fallback);
      const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
      const staged = /^(merge|rerun):(\d+)$/u.exec(nodeId);
      const moved = await this.navigate(nodeId, value, view, ctx, repository);
      if (moved) {
        view.screen = moved;
        view.repository = repository;
      } else if (approval?.[1] && approval[2] && value.kind === "press")
        settle = await this.decide(occurrenceId, view, approval[1], approval[2]);
      else if (staged?.[1] && staged[2] && value.kind === "press") {
        const merge = staged[1] === "merge";
        const entry = await this.describe(
          merge ? "forgejo.pr.merge" : "forgejo.run.rerun",
          merge ? { number: Number(staged[2]) } : { runId: Number(staged[2]) },
          repository,
          ctx,
        );
        const id = `w${++this.serial}`;
        view.pending.set(id, { ...entry, id, config, decide: undefined });
        view.notice = `Review ${entry.action} and press ${config.labels.post}.`;
      } else if (nodeId.startsWith("client:")) view.notice = NO_CLIENT_BUTTONS;
      else view.notice = "That action is no longer available.";
    } catch (error) {
      view.notice = messageOf(error);
    }
    try {
      await this.show(occurrenceId, scope, view, config);
    } finally {
      settle?.();
    }
    return { status: view.notice.slice(0, 256) };
  }
}
