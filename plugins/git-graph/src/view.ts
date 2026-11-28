import { randomUUID } from "node:crypto";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { GitError } from "../../git/src/git.ts";
import { ACTIONS, createBranch, resolveCommit, type Action } from "./actions.ts";
import type { Configuration } from "./config.ts";
import { Refusal, type Graph } from "./consumer.ts";
import { IDLE, VIEW } from "./declarations.ts";
import { readDetail, readDiff } from "./detail.ts";
import { layoutLanes } from "./lanes.ts";
import { readBranches, readLog } from "./log.ts";
import {
  interactionsOf,
  newView,
  panelChildren,
  type Drawn,
  type Node,
  type View as State,
  type Shown,
} from "./panel.ts";

/** The host frame is 64 KiB; a view past this much (a big diff) is cut before it is sent. */
const FRAME_BUDGET = 52_000;
const HANDOFF_MS = 15_000;

const USAGE =
  "Use /graph [range] [author:<name>] [path:<file>], /graph show <commit> or /graph checkout|cherry-pick|revert <commit>";

/** Shrinks the diff, the one node with room to spare, until the whole panel fits a frame. */
function fitFrame(children: Node[]): Node[] {
  const group = children.find((node) => node.kind === "group" && node.nodeId === "detail");
  const diff =
    group?.kind === "group"
      ? group.children.find((node) => node.nodeId === "diff" && "text" in node)
      : undefined;
  if (!diff || !("text" in diff)) return children;
  const whole = diff.text;
  for (
    let keep = whole.length;
    keep > 200 && Buffer.byteLength(JSON.stringify(children)) > FRAME_BUDGET;
  ) {
    keep = Math.floor(keep / 2);
    diff.text = `${whole.slice(0, keep)}\n… cut to fit the panel`;
  }
  return children;
}

/** The `/graph` panel: filters, the graph, a commit's detail and the actions on it. */
export class View {
  private readonly revisions = new Map<string, string>();
  private readonly states = new Map<string, State>();
  /** Sessions whose person opened /graph: a change made by a tool refreshes their panel. */
  private readonly opened = new Set<string>();

  constructor(
    private readonly graph: Graph,
    private readonly registration: { registrationId: string; revision: string },
    private readonly drawn: Drawn,
  ) {}

  private state(session: string): State {
    let state = this.states.get(session);
    if (!state) {
      state = newView();
      this.states.set(session, state);
    }
    return state;
  }

  /** Reads what the panel shows; a repository problem comes back as the notice. */
  private async read(
    config: Configuration,
    view: State,
  ): Promise<{ shown?: Shown; notice: string }> {
    if (!config.enabled) return { notice: "The git graph is turned off in its settings." };
    const cwd = this.graph.workspace;
    try {
      const { commits, more } = await readLog(
        cwd,
        {
          range: view.range,
          author: view.author,
          path: view.path,
          skip: view.offset,
          limit: config.rows,
        },
        config.scope,
      );
      const rows = layoutLanes(commits);
      let notice = "";
      let detail: Shown["detail"];
      if (view.selected !== "")
        try {
          const found = await readDetail(cwd, view.selected, config.maxFiles);
          const change = found.changes[view.file];
          detail = {
            detail: found,
            diff: change ? await readDiff(cwd, found, change, config.diffBytes) : "",
          };
        } catch (error) {
          view.selected = "";
          notice = error instanceof Error ? error.message : String(error);
        }
      const picture =
        config.image && this.drawn.image && rows.length > 0
          ? this.graph.picture(rows, config, view.selected === "" ? undefined : view.selected)
          : undefined;
      return {
        shown: {
          rows,
          more,
          branches: await readBranches(cwd, config.branchChoices),
          picture,
          detail,
        },
        notice,
      };
    } catch (error) {
      if (error instanceof GitError || error instanceof Refusal) return { notice: error.message };
      throw error;
    }
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const view = this.state(scope.sessionId);
    const read = await this.read(config, view);
    const message = [notice, read.notice].filter((part) => part !== "").join(" ");
    const children = fitFrame(
      panelChildren({
        view,
        config,
        drawn: this.drawn,
        notice: message,
        nowSeconds: this.graph.now(),
        shown: read.shown,
      }),
    );
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const result = await this.graph.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.registration.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.registration.revision,
      delivery: {
        kind: "panel",
        view: {
          target: {
            identity: {
              runtimeId: scope.runtimeId,
              historyId: scope.historyId,
              sessionId: scope.sessionId,
            },
            operationId: scope.operationId,
          },
          execution: {
            profileId: scope.profileId,
            runId: scope.runId,
            generation: scope.generation,
            configRevision: scope.configRevision,
          },
          scope: {
            pluginId: this.graph.host.instance.package.id,
            pluginGeneration: this.graph.host.instance.generation,
            viewId: VIEW,
            viewRevision: randomUUID(),
          },
          requiredInteractions: interactionsOf(children),
          fallback: { kind: "text", text: message === "" ? IDLE : message.slice(0, 1024) },
          root: { kind: "group", nodeId: "graph", label: "Commit graph", children },
        },
      },
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** Shows the panel again after a tool changed the repository, if the person has it open. */
  async refresh(occurrenceId: string, scope: PluginHostScope): Promise<void> {
    if (!this.opened.has(scope.sessionId)) return;
    try {
      await this.publish(
        occurrenceId,
        scope,
        await this.graph.host.settings(occurrenceId, scope),
        "",
      );
    } catch {
      // The change already happened; a stale panel must not turn its result into a failure.
    }
  }

  /**
   * `/graph [range] [author:<name>] [path:<file>]` sets the filters and shows the panel;
   * `/graph show <commit>` opens that commit's detail;
   * `/graph checkout|cherry-pick|revert <commit>` hands the change to `git.graph.apply`, whose
   * approval prompt and job apply.
   */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.graph.host.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 512)
    )
      throw new Error(USAGE);
    const config = await this.graph.host.settings(occurrenceId, scope);
    const words = (typeof argument === "string" ? argument.trim() : "")
      .split(/\s+/u)
      .filter(Boolean);
    const view = this.state(scope.sessionId);
    this.opened.add(scope.sessionId);
    let notice = "";
    let started = false;
    if (config.enabled && ACTIONS.includes(words[0] as Action)) {
      if (words.length !== 2) throw new Error(USAGE);
      await this.graph.host.effect(
        occurrenceId,
        {
          kind: "child.delegate",
          parentRunId: scope.runId,
          tool: "git.graph.apply",
          input: { action: words[0] as Action, commit: words[1] as string },
        },
        HANDOFF_MS,
      );
      notice = `${words[0]} ${words[1]} started: approve it when asked, and its result lands in the conversation.`;
      started = true;
    } else if (config.enabled && words[0] === "show") {
      if (words.length !== 2) throw new Error(USAGE);
      try {
        view.selected = await resolveCommit(this.graph.workspace, words[1] as string);
        view.file = 0;
      } catch (error) {
        if (!(error instanceof GitError)) throw error;
        notice = error.message;
      }
    } else if (config.enabled && words.length > 0) {
      let range = "";
      for (const word of words)
        if (word.startsWith("author:")) view.author = word.slice(7);
        else if (word.startsWith("path:")) view.path = word.slice(5);
        else if (range === "") range = word;
        else throw new Error(USAGE);
      view.range = range === "" ? view.range : range;
      view.offset = 0;
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: started ? "started" : "shown" };
  }

  /** A choice, a typed filter, a new branch name or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.graph.host.instance.profileId) throw new Error("Profile mismatch");
    this.opened.add(scope.sessionId);
    const config = await this.graph.host.settings(occurrenceId, scope);
    const view = this.state(scope.sessionId);
    let notice = "";
    try {
      notice = await this.apply(config, view, nodeId, value);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
      notice = error.message;
    }
    await this.publish(occurrenceId, scope, config, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }

  /** Changes the panel's state for one action; the returned text is the notice. */
  private async apply(
    config: Configuration,
    view: State,
    nodeId: string,
    value: PluginHostMethodMap["plugin.view.action"]["params"]["value"],
  ): Promise<string> {
    if (!config.enabled) return "";
    if (value.kind === "choice") {
      if (nodeId === "branch") {
        view.range = value.optionId === "all" ? "all" : value.optionId.replace(/^b:/u, "");
        view.offset = 0;
      } else if (nodeId === "commit") {
        view.selected = value.optionId;
        view.file = 0;
      } else if (nodeId === "file") view.file = Number(value.optionId.replace(/^f/u, "")) || 0;
      else return "That action is no longer available.";
      return "";
    }
    if (value.kind === "input") {
      const typed = value.text.trim();
      if (nodeId === "author") view.author = typed;
      else if (nodeId === "path") view.path = typed;
      else if (nodeId === "range") view.range = typed;
      else if (nodeId === "newbranch") {
        if (typed === "" || view.selected === "") return "";
        const hash = await createBranch(this.graph.workspace, typed, view.selected);
        return `Created branch ${typed} at ${hash.slice(0, config.hashLength)}.`;
      } else return "That action is no longer available.";
      view.offset = 0;
      return "";
    }
    if (nodeId === "next") view.offset += config.rows;
    else if (nodeId === "prev") view.offset = Math.max(0, view.offset - config.rows);
    else if (nodeId === "close") view.selected = "";
    else if (nodeId !== "refresh") return "That action is no longer available.";
    return "";
  }
}
