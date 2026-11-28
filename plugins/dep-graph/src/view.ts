import { randomUUID } from "node:crypto";
import type { PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import type { Configuration, Direction } from "./config.ts";
import type { Graph } from "./consumer.ts";
import { IDLE, VIEW } from "./declarations.ts";
import { find, focus, type Deps } from "./graph.ts";
import {
  interactionsOf,
  newView,
  panelChildren,
  topOf,
  type Drawn,
  type View as State,
  type Shown,
} from "./panel.ts";

/** The host frame is 64 KiB; a panel past this much is cut before it is sent. */
const FRAME_BUDGET = 52_000;
const USAGE = "Use /imports [file] [in|out|both] [depth]";
const DIRECTIONS: readonly string[] = ["in", "out", "both"];

/** The `/imports` panel: the graph around a file, what breaks, cycles, the busiest files, orphans. */
export class View {
  private readonly revisions = new Map<string, string>();
  private readonly states = new Map<string, State>();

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

  /** Reads what the panel shows; a problem with the typed file comes back as the notice. */
  private read(config: Configuration, view: State): { shown?: Shown; notice: string } {
    if (!config.enabled) return { notice: "The dependency graph is turned off in its settings." };
    const deps = this.graph.scan(config);
    let notice = "";
    let file: string | undefined;
    if (view.file !== "") {
      const found = find(deps, view.file);
      file = found.file;
      if (file === undefined)
        notice = `${view.file} is not in the import graph.${
          found.candidates.length > 0 ? ` Did you mean: ${found.candidates.join(", ")}?` : ""
        }`;
    }
    file ??= topOf(deps, config)[0]?.file;
    const direction = view.direction ?? config.direction;
    const depth = Math.min(view.depth ?? config.depth, config.maxDepth);
    const around = file === undefined ? undefined : focus(deps, file, direction, depth);
    const picture =
      around && config.image && this.drawn.image && around.level.size > 1
        ? this.graph.picture(around, deps, config)
        : undefined;
    return { shown: { deps, focus: around, direction, depth, picture }, notice };
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
  ) {
    const view = this.state(scope.sessionId);
    const read = this.read(config, view);
    const message = [notice, read.notice].filter((part) => part !== "").join(" ");
    const children = panelChildren({
      view,
      config,
      drawn: this.drawn,
      notice: message,
      shown: read.shown,
    });
    if (Buffer.byteLength(JSON.stringify(children)) > FRAME_BUDGET)
      children.splice(
        0,
        children.length,
        {
          kind: "text",
          nodeId: "notice",
          text: "The panel is too large to show: lower the list rows in the settings.",
        },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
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
          root: { kind: "group", nodeId: "deps", label: "Import graph", children },
        },
      },
    } as never);
    const revision = (result as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** `/imports [file] [in|out|both] [depth]` sets what the panel follows and shows it. */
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
    if (config.enabled)
      for (const word of words)
        if (DIRECTIONS.includes(word)) view.direction = word as Direction;
        else if (/^\d+$/u.test(word)) {
          const depth = Number(word);
          if (depth < 1 || depth > config.maxDepth)
            throw new Error(`The depth is a number from 1 to ${config.maxDepth}`);
          view.depth = depth;
        } else view.file = word;
    await this.publish(occurrenceId, scope, config, "");
    return { status: "shown" };
  }

  /** A typed file, a choice or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.graph.host.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.graph.host.settings(occurrenceId, scope);
    const view = this.state(scope.sessionId);
    const notice = config.enabled ? this.apply(config, view, nodeId, value) : "";
    await this.publish(occurrenceId, scope, config, notice);
    return { status: (notice === "" ? "Shown." : notice).slice(0, 256) };
  }

  /** Changes the panel's state for one action; the returned text is the notice. */
  private apply(
    config: Configuration,
    view: State,
    nodeId: string,
    value: PluginHostMethodMap["plugin.view.action"]["params"]["value"],
  ): string {
    if (value.kind === "choice") {
      if (nodeId === "direction" && DIRECTIONS.includes(value.optionId))
        view.direction = value.optionId as Direction;
      else if (nodeId === "depth")
        view.depth = Math.min(Number(value.optionId) || 1, config.maxDepth);
      else if (nodeId === "pick") {
        const deps: Deps = this.graph.scan(config);
        const row = topOf(deps, config)[Number(value.optionId.replace(/^p/u, ""))];
        if (row) view.file = row.file;
      } else return "That action is no longer available.";
      return "";
    }
    if (value.kind === "input") {
      if (nodeId !== "file") return "That action is no longer available.";
      view.file = value.text.trim();
      return "";
    }
    return nodeId === "refresh" ? "" : "That action is no longer available.";
  }
}
