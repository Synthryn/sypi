import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import {
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  confirmDialog,
  expectDialogValue,
  toHostJson,
} from "@synthryn/sypi/sdk/host";
import { apply } from "./apply.ts";
import { insideDir, Refusal } from "./cli.ts";
import { fill, type Configuration } from "./config.ts";
import { findRoots } from "./detect.ts";
import type { Host } from "./host.ts";
import type { Jobs } from "./jobs.ts";
import { panelChildren, type View } from "./panel.ts";
import type { Publisher } from "./publish.ts";
import { refusal, type Result } from "./result.ts";
import type { Review } from "./review.ts";
import { isDigest, type Plans } from "./store.ts";
import { askApply, confirm, type Session } from "./session.ts";
import { currentWorkspace, hasConfiguration, place, targetOf, type Ctx } from "./target.ts";
import {
  fmt,
  plan,
  planDestroy,
  planSummary,
  stateList,
  stateShow,
  validate,
  type Tool,
} from "./tools.ts";
import { workspaceList, workspaceSelect } from "./workspaces.ts";
import { resolve } from "node:path";

export type Outcome = { readonly status: "unchanged" };
const UNCHANGED: Outcome = { status: "unchanged" };
export const IDLE =
  "Use /tf to plan a Terraform directory, review what changes, and validate, check formatting or list the state.";

const TOOLS: Readonly<Record<string, Tool>> = {
  "tf.plan": plan,
  "tf.plan.destroy": planDestroy,
  "tf.validate": validate,
  "tf.fmt": fmt,
  "tf.state.list": stateList,
  "tf.state.show": stateShow,
  "tf.apply": apply,
  "tf.plan.summary": planSummary,
  "tf.workspace.list": workspaceList,
  "tf.workspace.select": workspaceSelect,
};
const RUNS: Readonly<Record<string, string>> = {
  plan: "tf.plan",
  validate: "tf.validate",
  fmt: "tf.fmt",
  state: "tf.state.list",
  workspaces: "tf.workspace.list",
};
/** How far below the workspace root /tf looks for root modules. */
const ROOT_DEPTH = 3;
/** Milliseconds a panel apply waits for the job before it leaves it running in the Jobs tray. */
const PANEL_WAIT_MS = 20_000;
/** Longest a production question waits for its answer. */
const DIALOG_MS = 120_000;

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

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        dir: undefined,
        planned: undefined,
        selected: undefined,
        shown: undefined,
        page: 1,
        pending: undefined,
        workspaces: undefined,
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
      remember: (review: Review, digest: string, dir: string, workspace: string) => {
        session.planned = { review, digest, dir, workspace };
        session.selected = review.changes[0]?.address;
        Object.assign(session, { shown: undefined, page: 1, pending: undefined });
      },
      remainingMs,
      signal,
      confirm: async (title, message) => {
        try {
          const value = await this.host.effect(
            occurrenceId,
            confirmDialog(title, { message, confirmLabel: "Apply", declineLabel: "Refuse" }),
            Math.min(remainingMs, DIALOG_MS),
          );
          return expectDialogValue(value).confirmed === true;
        } catch {
          return false;
        }
      },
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
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    if (tool === "tf.apply.preview") {
      const digest = (input as { digest?: unknown }).digest;
      if (!isDigest(digest)) return null;
      const saved = this.plans.load(digest, config.planMaxAgeMinutes * 60_000);
      const { create, update, replace, delete: destroy } = saved.counts;
      return `Applies the plan ${saved.tool} saved for ${saved.dir} (workspace ${saved.workspace}): ${create} to create, ${update} to change, ${replace} to replace, ${destroy} to destroy.`;
    }
    const run = TOOLS[tool];
    if (!run) throw new Error("Unknown handler");
    let result: Result;
    try {
      if (!config.enabled) throw new Refusal("The terraform plugin is turned off in its settings.");
      result = await run(input, this.ctx(occurrenceId, scope, config, remainingMs, signal));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return toHostJson(refusal(error.message));
    }
    if (tool === "tf.apply" && result.status === "ok") this.afterApply(scope, result.digest);
    try {
      await this.status(occurrenceId, scope, config);
    } catch {
      // The call already ran; a stale status must not turn its result into a failure.
    }
    return toHostJson(result);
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

  /** The directory the panel works in: the one chosen, else the setting, else the only root module below the workspace. */
  private dirOf(config: Configuration, session: Session, roots = findRoots(this.root, ROOT_DEPTH)) {
    if (session.dir !== undefined) return session.dir;
    return config.dir === "." && roots.length > 0 && !roots.includes(".")
      ? (roots[0] as string)
      : config.dir;
  }

  private async view(config: Configuration, session: Session, ctx: Ctx): Promise<View> {
    const roots = config.enabled ? findRoots(this.root, ROOT_DEPTH) : [];
    const base = {
      notice: session.notice,
      dir: this.dirOf(config, session, roots),
      planned: session.planned,
      selected: session.selected,
      shown: session.shown,
      roots,
      page: session.page,
      pending: session.pending,
      workspaces: session.workspaces,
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
      // A plan belongs to the workspace it was made for; after a switch it describes nothing here.
      const stale = base.planned !== undefined && base.planned.workspace !== target.workspace;
      return {
        ...base,
        ...(stale
          ? {
              planned: undefined,
              pending: undefined,
              notice: `The saved plan was made for workspace ${base.planned?.workspace}: plan again here.`,
            }
          : {}),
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
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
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
    Object.assign(session, {
      dir,
      planned: undefined,
      selected: undefined,
      shown: undefined,
      page: 1,
      pending: undefined,
      workspaces: undefined,
    });
  }

  /** Runs a panel button's tool and keeps what it found for the panel. */
  private async perform(session: Session, tool: string, ctx: Ctx, input: Record<string, string>) {
    const result = (await TOOLS[tool]?.(input, ctx)) as Result;
    if (result.refused || result.status !== "ok") session.notice = result.summary;
    else if (tool === "tf.plan") {
      session.notice =
        result.digest === ""
          ? result.summary
          : `Saved plan ${result.digest.slice(0, 8)}: Apply asks you to confirm before it runs.`;
      if (result.digest === "") Object.assign(session, { planned: undefined, selected: undefined });
    } else if (tool === "tf.workspace.select") {
      Object.assign(session, { workspaces: undefined, shown: undefined });
      session.notice = result.summary;
    } else {
      if (tool === "tf.workspace.list") session.workspaces = result.rows.map((row) => row[0] ?? "");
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
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const ctx = this.ctx(occurrenceId, scope, config, Infinity, undefined);
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    const dir = this.dirOf(config, session);
    try {
      if (value.kind === "input" && nodeId === "dir") {
        const typed = value.text.trim();
        if (typed !== "") this.chooseDir(session, typed);
      } else if (value.kind !== "press")
        session.notice = "Not changed: that action is not supported.";
      else if (nodeId === "confirm") await confirm(session, { ...ctx, remainingMs: PANEL_WAIT_MS });
      else if (nodeId === "cancel")
        Object.assign(session, { pending: undefined, notice: "Cancelled." });
      else {
        session.pending = undefined;
        if (verb === "refresh") session.shown = undefined;
        else if (verb === "apply") askApply(session, config);
        else if (verb === "page")
          session.page = Math.max(1, session.page + (rest === "next" ? 1 : -1));
        else if (verb === "root") {
          const next = findRoots(this.root, ROOT_DEPTH)[Number(rest)];
          if (next === undefined) session.notice = "That root module is gone: press Refresh.";
          else this.chooseDir(session, next);
        } else if (verb === "select")
          session.selected =
            session.planned?.review.changes[Number(rest)]?.address ?? session.selected;
        else if (verb === "ws") {
          const name = session.workspaces?.[Number(rest)];
          if (name === undefined) session.notice = "That workspace is gone: press Workspaces.";
          else await this.perform(session, "tf.workspace.select", ctx, { dir, name });
        } else if (verb === "run" && RUNS[rest]) {
          session.shown = undefined;
          if (rest !== "workspaces") session.workspaces = undefined;
          await this.perform(session, RUNS[rest], ctx, { dir });
        } else if (nodeId.startsWith("client:"))
          session.notice =
            "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
        else session.notice = "That action is no longer available.";
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
