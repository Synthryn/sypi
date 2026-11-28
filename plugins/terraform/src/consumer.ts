import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { apply } from "./apply.ts";
import { insideDir, Refusal } from "./cli.ts";
import { fill, type Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import type { Jobs } from "./jobs.ts";
import { panelChildren, type Planned, type Shown, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { refusal, type Result } from "./result.ts";
import type { Review } from "./review.ts";
import type { Plans } from "./store.ts";
import { currentWorkspace, hasConfiguration, place, targetOf, type Ctx } from "./target.ts";
import { fmt, plan, stateList, stateShow, validate, type Tool } from "./tools.ts";
import { resolve } from "node:path";

export type Outcome = { readonly status: "unchanged" };
const UNCHANGED: Outcome = { status: "unchanged" };
export const IDLE =
  "Use /tf to plan a Terraform directory, review what changes, and validate, check formatting or list the state.";

const TOOLS: Readonly<Record<string, Tool>> = {
  "tf.plan": plan,
  "tf.validate": validate,
  "tf.fmt": fmt,
  "tf.state.list": stateList,
  "tf.state.show": stateShow,
  "tf.apply": apply,
};
const RUNS: Readonly<Record<string, string>> = {
  plan: "tf.plan",
  validate: "tf.validate",
  fmt: "tf.fmt",
  state: "tf.state.list",
};

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  dir: string | undefined;
  planned: Planned | undefined;
  selected: string | undefined;
  shown: Shown | undefined;
  notice: string;
}

/** The tools, the /tf command and its panel, and the status segment. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();
  private readonly applying = new Set<string>();

  constructor(
    private readonly host: Host,
    private readonly plans: Plans,
    readonly jobs: Jobs,
    private readonly publisher: Publisher,
    private readonly root: string,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        dir: undefined,
        planned: undefined,
        selected: undefined,
        shown: undefined,
        notice: "",
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private ctx(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    remainingMs: number,
    signal: AbortSignal | undefined,
  ): Ctx {
    const session = this.session(scope);
    return {
      config,
      root: this.root,
      plans: this.plans,
      jobs: this.jobs,
      applying: this.applying,
      register: async (jobId, title) => {
        await this.host.effect(occurrenceId, {
          kind: "job.register",
          jobId,
          title,
          stoppable: true,
        });
      },
      remember: (review: Review, digest: string, dir: string) => {
        session.planned = { review, digest, dir };
        session.selected = review.changes[0]?.address;
        session.shown = undefined;
      },
      remainingMs,
      signal,
    };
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
    const run = TOOLS[tool];
    if (!run) throw new Error("Unknown handler");
    let result: Result;
    try {
      if (!config.enabled) throw new Refusal("The terraform plugin is turned off in its settings.");
      result = await run(input, this.ctx(occurrenceId, scope, config, remainingMs, signal));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return refusal(error.message) as unknown as PluginHostJson;
    }
    if (tool === "tf.apply" && result.status === "ok") this.afterApply(scope, result.digest);
    try {
      await this.status(occurrenceId, scope, config);
    } catch {
      // The call already ran; a stale status must not turn its result into a failure.
    }
    return result as unknown as PluginHostJson;
  }

  /** A plan that was applied no longer describes anything. */
  private afterApply(scope: PluginHostScope, digest: string) {
    const session = this.session(scope);
    if (session.planned?.digest === digest)
      Object.assign(session, { planned: undefined, selected: undefined });
  }

  /** The status segment: the workspace of the default directory, in the danger tone where it is protected. */
  private async status(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    let text = "";
    let danger = false;
    if (config.statusSegment && config.enabled)
      try {
        const cwd = resolve(this.root, insideDir(this.root, config.dir));
        if (hasConfiguration(cwd)) {
          const workspace = currentWorkspace(cwd);
          text = fill(config.statusFormat, { workspace, dir: config.dir });
          danger = config.statusTone && place(config, config.dir, workspace).protected;
        }
      } catch {
        // No such directory: the segment hides rather than shows a stale one.
      }
    await this.publisher.status(occurrenceId, scope, text, danger ? "danger" : "neutral");
  }

  /** `model.before_request`: keeps the status segment current while the person works. */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    if (input.phase !== "model.before_request") return UNCHANGED;
    try {
      await this.status(
        occurrenceId,
        input.scope,
        await this.host.settings(occurrenceId, input.scope),
      );
    } catch {
      // The status is a convenience; the request must not suffer.
    }
    return UNCHANGED;
  }

  private async view(config: Configuration, session: Session, ctx: Ctx): Promise<View> {
    const base = {
      notice: session.notice,
      dir: session.dir ?? config.dir,
      planned: session.planned,
      selected: session.selected,
      shown: session.shown,
    };
    if (!config.enabled)
      return {
        ...base,
        notice: "The terraform plugin is turned off in its settings.",
        tool: "",
        workspace: "",
        protected: false,
      };
    try {
      const target = targetOf(ctx, { dir: base.dir });
      return {
        ...base,
        dir: target.dir,
        tool: target.program.name,
        workspace: target.workspace,
        protected: target.protected,
      };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...base, notice: error.message, tool: "", workspace: "", protected: false };
    }
  }

  private async show(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const session = this.session(scope);
    const view = await this.view(
      config,
      session,
      this.ctx(occurrenceId, scope, config, Infinity, undefined),
    );
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config, this.publisher.drawn),
      view.notice === "" ? IDLE : view.notice,
    );
    await this.status(occurrenceId, scope, config);
    return { status: (view.notice || "shown").slice(0, 256) };
  }

  /** `/tf [directory]`: shows the panel, for the directory when one is named. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 1100)
    )
      throw new Error("Use /tf [directory]");
    const said = typeof argument === "string" ? argument.trim() : "";
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    if (said !== "") this.chooseDir(session, said);
    return this.show(occurrenceId, scope, config);
  }

  /** A directory for the panel; the plan and output of the previous one no longer apply. */
  private chooseDir(session: Session, dir: string) {
    if (dir === (session.dir ?? "")) return;
    Object.assign(session, { dir, planned: undefined, selected: undefined, shown: undefined });
  }

  /** Runs a panel button's tool and keeps what it found for the panel. */
  private async perform(session: Session, tool: string, ctx: Ctx, dir: string) {
    const result = (await TOOLS[tool]?.({ dir }, ctx)) as Result;
    if (result.refused || result.status !== "ok") session.notice = result.summary;
    else if (tool === "tf.plan") {
      session.notice = result.summary;
      if (result.digest === "") Object.assign(session, { planned: undefined, selected: undefined });
    } else {
      session.shown = {
        title: result.summary,
        columns: result.columns,
        rows: result.rows,
        text: result.text,
      };
    }
  }

  /** A press or a typed directory in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const ctx = this.ctx(occurrenceId, scope, config, Infinity, undefined);
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    try {
      if (value.kind === "input" && nodeId === "dir") {
        const dir = value.text.trim();
        if (dir !== "") this.chooseDir(session, dir);
      } else if (value.kind !== "press")
        session.notice = "Not changed: that action is not supported.";
      else if (verb === "refresh") session.shown = undefined;
      else if (verb === "select")
        session.selected =
          session.planned?.review.changes[Number(rest)]?.address ?? session.selected;
      else if (verb === "run" && RUNS[rest]) {
        session.shown = undefined;
        await this.perform(session, RUNS[rest], ctx, session.dir ?? config.dir);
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
