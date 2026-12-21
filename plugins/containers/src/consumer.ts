import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { cliEnv, composeFile, findRuntime, Refusal } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { countOf, type Counts, type Engine } from "./engine.ts";
import type { Follows } from "./follow.ts";
import type { Host } from "./host.ts";
import type { Tone } from "./nodes.ts";
import { panelChildren, TABS, type View } from "./panel.ts";
import type { Container } from "./parse.ts";
import type { Kind, Plan } from "./plans.ts";
import type { Publisher } from "./publish.ts";
import { printed, refusal, type Result } from "./result.ts";

export type Outcome = { readonly status: "unchanged" };
const UNCHANGED: Outcome = { status: "unchanged" };
export const IDLE =
  "Use /containers to see the containers, images, volumes and networks and act on them.";

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  tab: Kind;
  selected: string | undefined;
  logs: { name: string; text: string } | undefined;
  pending: Plan | undefined;
  notice: string;
  known: readonly Container[];
  open: boolean;
  checkedAt: number;
}

const fill = (format: string, counts: Counts) =>
  format
    .replaceAll("{running}", String(counts.running))
    .replaceAll("{total}", String(counts.total))
    .replaceAll("{unhealthy}", String(counts.unhealthy));

/** The tools, the /containers command and its panel, and the status segment. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: Host,
    private readonly engine: Engine,
    readonly follows: Follows,
    private readonly publisher: Publisher,
    private readonly clock: () => number = Date.now,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        tab: "containers",
        selected: undefined,
        logs: undefined,
        pending: undefined,
        notice: "",
        known: [],
        open: false,
        checkedAt: 0,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private async followed(occurrenceId: string, plan: Plan, config: Configuration): Promise<Result> {
    if (!config.hostJobs)
      throw new Refusal(
        "Following logs shows them in the Jobs tray: turn hostJobs on in the plugin settings.",
      );
    if (this.follows.running() >= config.maxFollowing)
      throw new Refusal(
        `${config.maxFollowing} logs are already followed. Stop one in the Jobs tray first.`,
      );
    const { argv, shown } = this.engine.command(plan, config);
    const { id, effect } = this.follows.start(
      argv,
      cliEnv(config),
      this.engine.workspace,
      shown,
      config.followSeconds,
    );
    try {
      await this.host.effect(occurrenceId, effect);
    } catch {
      this.follows.drop(id);
      throw new Refusal("The host did not accept the log as a job, so it was not followed.");
    }
    this.follows.confirm(id);
    const first = await this.follows.preview(id, config.followPreviewSeconds * 1000);
    const lines = first.text.trimEnd() === "" ? 0 : first.text.trimEnd().split("\n").length;
    return printed(
      "logs",
      first.ended
        ? `The log ended after ${lines} lines.`
        : `Following in the Jobs tray as ${id} (stop it there; it ends after ${config.followSeconds} s). ${lines} lines so far.`,
      shown,
      first.text,
      {
        code: 0,
        stdout: first.text,
        stderr: "",
        truncated: false,
        timedOut: false,
        aborted: false,
      },
      { status: first.ended ? "ok" : "following", job: id },
    );
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    let result: Result;
    try {
      const plan = this.engine.plan(tool, input, config);
      result = plan.follow
        ? await this.followed(occurrenceId, plan, config)
        : await this.engine.run(plan, config, remainingMs, signal);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return toHostJson(refusal(error.message));
    }
    await this.refresh(occurrenceId, scope, config, changesState(tool));
    return toHostJson(result);
  }

  /** After a call: the status segment (when on) and the panel (when the person has it open) show the new state. */
  private async refresh(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    changed: boolean,
  ) {
    const session = this.session(scope);
    try {
      if (session.open) await this.show(occurrenceId, scope, config);
      else await this.status(occurrenceId, scope, config, changed);
    } catch {
      // The call already ran; a stale panel or status must not turn its result into a failure.
    }
  }

  /** The status segment: running containers, toned while one is unhealthy; hidden when the setting is off. */
  private async status(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    force: boolean,
    counts?: Counts,
  ) {
    const session = this.session(scope);
    if (!config.statusSegment || !config.enabled)
      return this.publisher.status(occurrenceId, scope, "");
    const now = this.clock();
    if (!counts) {
      if (!force && now - session.checkedAt < config.statusPollSeconds * 1000) return;
      try {
        session.known = await this.engine.snapshot(config);
        counts = countOf(session.known);
      } catch {
        return this.publisher.status(occurrenceId, scope, "");
      }
    }
    session.checkedAt = now;
    const bad = counts.unhealthy > 0;
    const tone: Tone = bad ? config.unhealthyTone : "neutral";
    return this.publisher.status(
      occurrenceId,
      scope,
      fill(bad ? config.unhealthyFormat : config.statusFormat, counts),
      tone,
    );
  }

  /** `model.before_request`: keeps the status segment current while the person works. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request") return UNCHANGED;
    try {
      const config = await this.host.settings(occurrenceId, input.scope);
      await this.status(occurrenceId, input.scope, config, false);
    } catch {
      // The status is a convenience; the request must not suffer.
    }
    return UNCHANGED;
  }

  private async view(config: Configuration, session: Session, signal?: AbortSignal): Promise<View> {
    const base = {
      runtime: "",
      notice: session.notice,
      pending: undefined as string | undefined,
      tab: session.tab,
      counts: undefined as Counts | undefined,
      containers: [] as readonly Container[],
      selected: undefined as Container | undefined,
      logs: session.logs,
      other: undefined as View["other"],
      composeFile: undefined as string | undefined,
    };
    const note = (text: string) =>
      (base.notice = `${base.notice ? `${base.notice}\n` : ""}${text}`);
    if (!config.enabled)
      return { ...base, notice: "The containers plugin is turned off in its settings." };
    try {
      if (session.pending) base.pending = this.engine.command(session.pending, config).shown;
      base.runtime = findRuntime(config).name;
      session.known = await this.engine.snapshot(config);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...base, notice: error.message };
    }
    base.containers = session.known;
    base.counts = countOf(session.known);
    base.selected = session.known.find((c) => c.id === session.selected);
    if (session.tab !== "containers") {
      try {
        const result = await this.engine.run(
          this.engine.plan("containers.list", { kind: session.tab, all: true }, config),
          config,
          undefined,
          signal,
        );
        if (result.status === "ok") base.other = { columns: result.columns, rows: result.rows };
        else note(result.summary);
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        note(error.message);
      }
      if (session.tab === "compose")
        try {
          base.composeFile = composeFile(this.engine.workspace, config);
        } catch {
          base.composeFile = undefined;
        }
    }
    return base;
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const view = await this.view(config, session);
    const children = panelChildren(view, config, this.publisher.drawn);
    await this.publisher.panel(
      occurrenceId,
      scope,
      children,
      view.notice === "" ? IDLE : view.notice,
    );
    if (view.counts) await this.status(occurrenceId, scope, config, true, view.counts);
  }

  /** `/containers [containers|compose|images|volumes|networks]`: shows the panel on that tab. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 64)
    )
      throw new Error(`Use /containers [${TABS.join("|")}]`);
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.open = true;
    session.notice = "";
    const tab = TABS.find((candidate) => candidate === said);
    if (tab) session.tab = tab;
    else if (said !== "") session.notice = `No view "${said}". Use ${TABS.join(", ")}.`;
    await this.show(occurrenceId, scope, config);
    return { status: "shown" };
  }

  private find(session: Session, id: string): Container {
    const found = session.known.find((c) => c.id === id);
    if (!found) throw new Refusal("That container is gone: press Refresh.");
    return found;
  }

  /** Runs a change the person pressed, or parks it until Confirm when the settings say to show the command first. */
  private async change(session: Session, config: Configuration, plan: Plan): Promise<string> {
    if (config.confirmPanelActions) {
      session.pending = plan;
      return "";
    }
    return this.perform(session, config, plan);
  }

  private async perform(session: Session, config: Configuration, plan: Plan): Promise<string> {
    const result = await this.engine.run(plan, config);
    session.logs = undefined;
    return result.status === "ok" ? result.summary : result.summary || result.text;
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.open = true;
    session.notice = "";
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    try {
      if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
      else if (verb === "refresh") session.logs = undefined;
      else if (verb === "tab") {
        const tab = TABS.find((candidate) => candidate === rest);
        if (tab) Object.assign(session, { tab, pending: undefined });
      } else if (verb === "select")
        Object.assign(session, {
          selected: this.find(session, rest).id,
          logs: undefined,
          pending: undefined,
        });
      else if (verb === "logs") {
        const c = this.find(session, rest);
        const result = await this.engine.run(
          this.engine.plan("containers.logs", { name: c.name, tail: config.panelLogLines }, config),
          config,
        );
        session.logs = {
          name: c.name,
          text: result.status === "ok" ? result.text : result.summary,
        };
      } else if (verb === "start" || verb === "stop" || verb === "restart" || verb === "rm") {
        const c = this.find(session, rest);
        const plan = this.engine.plan("containers.act", { action: verb, names: [c.name] }, config);
        session.notice = await this.change(session, config, plan);
      } else if (verb === "compose") {
        const plan = this.engine.plan("containers.compose", { action: rest }, config);
        session.notice = await this.change(session, config, plan);
      } else if (nodeId === "confirm" && session.pending) {
        const plan = session.pending;
        session.pending = undefined;
        session.notice = await this.perform(session, config, plan);
      } else if (nodeId === "cancel") {
        session.pending = undefined;
        session.notice = "Cancelled.";
      } else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else session.notice = "That action is no longer available.";
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}

const changesState = (tool: string): boolean =>
  ["containers.act", "containers.exec", "containers.compose", "containers.build"].includes(tool);
