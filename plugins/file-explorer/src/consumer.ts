import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { basename } from "node:path";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { IDLE, root, VIEW } from "./declarations.ts";
import { preview, relativeInside, resolveInside } from "./files.ts";
import { changedFolders, repoStatus, type Repo } from "./git.ts";
import { interactionsOf, markWord, panelChildren, FILTER_BYTES, type Detail } from "./panel.ts";
import { Recent } from "./recent.ts";
import { searchRows, treeRows, type Tree } from "./tree.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

const UNCHANGED = { status: "unchanged" } as const;
/** Largest delivery the panel stays under (a host frame is 65536). */
const BUDGET = 56_000;
/** git is asked again after this long, or at once on Refresh and after the agent changed a file. */
const STATUS_TTL_MS = 3000;

/** What one session's panel shows. */
interface View {
  readonly expanded: Set<string>;
  selected: string | undefined;
  filter: string;
  offset: number;
  /** The first preview line shown; undefined while the preview is closed. */
  previewFrom: number | undefined;
}

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const ago = (ms: number) => {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1
    ? "just now"
    : minutes < 60
      ? `${minutes} min ago`
      : `${Math.floor(minutes / 60)} h ago`;
};

/** The /files command, its panel and the hooks that learn what the agent changed. */
export class Consumer {
  private readonly revisions = new Map<string, string>();
  private readonly configs = new Map<string, Configuration>();
  private readonly views = new Map<string, View>();
  /** Sessions whose person opened /files: their panel follows the agent's changes. */
  private readonly stale = new Set<string>();
  private status: { at: number; repo: Repo | undefined } | undefined;

  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
    readonly recent = new Recent(),
    private readonly clock: () => number = Date.now,
  ) {}

  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.request("host.configuration.read", {
      instanceId: this.instance.instanceId,
      occurrenceId,
    });
    if (captured.configRevision !== scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    if (this.configs.size > 16) this.configs.clear();
    this.configs.set(scope.configRevision, config);
    return config;
  }

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }

  private viewOf(sessionId: string): View {
    let view = this.views.get(sessionId);
    if (!view) {
      view = {
        expanded: new Set(),
        selected: undefined,
        filter: "",
        offset: 0,
        previewFrom: undefined,
      };
      this.views.set(sessionId, view);
    }
    return view;
  }

  private repo(force: boolean): Repo | undefined {
    const now = this.clock();
    if (force || !this.status || now - this.status.at > STATUS_TTL_MS)
      this.status = { at: now, repo: repoStatus(this.workspace) };
    return this.status.repo;
  }

  private detailOf(
    view: View,
    config: Configuration,
    marks: ReadonlyMap<string, string>,
    agent: ReadonlyMap<string, number>,
  ): Detail | undefined {
    const path = view.selected;
    if (path === undefined) return undefined;
    const absolute = resolveInside(this.workspace, path);
    let stats;
    try {
      stats = absolute === undefined ? undefined : lstatSync(absolute);
    } catch {
      stats = undefined;
    }
    if (!stats || absolute === undefined)
      return {
        path,
        facts: "This path is gone.",
        preview: undefined,
        previewMore: false,
        previewBack: false,
      };
    // A folder is only opened or closed: there is nothing to do with it that its row does not do.
    if (stats.isDirectory()) return undefined;
    const mark = marks.get(path);
    const at = agent.get(path);
    const facts = [
      size(stats.size),
      `changed ${ago(this.clock() - stats.mtimeMs)}`,
      ...(config.markers && mark ? [`git: ${markWord(mark)}`] : []),
      ...(config.highlightAgent && at !== undefined
        ? [`the agent changed it ${ago(this.clock() - at)}`]
        : []),
    ].join("  ·  ");
    if (view.previewFrom === undefined || !config.actions.includes("preview"))
      return { path, facts, preview: undefined, previewMore: false, previewBack: false };
    const shown = preview(path, absolute, view.previewFrom, config);
    return {
      path,
      facts,
      preview: shown.text,
      previewMore: shown.more,
      previewBack: view.previewFrom > 0,
    };
  }

  private children(sessionId: string, config: Configuration, notice: string, force: boolean) {
    const view = this.viewOf(sessionId);
    const repo = this.repo(force);
    const inRepo = repo !== undefined;
    const tree: Tree =
      view.filter === ""
        ? treeRows(this.workspace, view.expanded, config, inRepo)
        : searchRows(this.workspace, view.filter, config, inRepo);
    const page = config.rowsShown;
    view.offset = Math.max(
      0,
      Math.min(view.offset, Math.floor(Math.max(0, tree.rows.length - 1) / page) * page),
    );
    const recent = config.highlightAgent
      ? this.recent.within(sessionId, config.recentMinutes, this.clock())
      : new Map<string, number>();
    const agent = new Set([...recent.keys(), ...changedFolders(recent.keys())]);
    const marks = repo?.marks ?? new Map<string, string>();
    const build = (lines: number) =>
      panelChildren({
        config: { ...config, previewLines: lines },
        root: basename(this.workspace),
        rows: tree.rows,
        capped: tree.capped,
        offset: view.offset,
        selected: view.selected,
        filter: view.filter,
        marks,
        dirty: repo?.dirty ?? new Set<string>(),
        agent,
        detail: this.detailOf(view, { ...config, previewLines: lines }, marks, recent),
        inRepo,
        notice,
      });
    let lines = config.previewLines;
    let nodes = build(lines);
    while (Buffer.byteLength(JSON.stringify(nodes)) > BUDGET && lines > 1) {
      lines = Math.floor(lines / 2);
      nodes = build(lines);
    }
    return nodes;
  }

  private async publish(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    notice: string,
    force = false,
  ) {
    const children = this.children(scope.sessionId, config, notice, force);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery: ContributionDelivery = {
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
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: { kind: "text", text: (notice === "" ? IDLE : notice).slice(0, 1024) },
        root: { ...root, children } as never,
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    const revision =
      typeof result === "object" && result !== null && "revision" in result
        ? result.revision
        : undefined;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  /** `tool.before_effect` learns which files the agent changes; `model.before_request` redraws an open panel. */
  async hook(occurrenceId: string, input: PluginTransformInput) {
    try {
      const { scope } = input;
      const config = await this.settings(occurrenceId, scope);
      if (!config.enabled) return UNCHANGED;
      if (input.phase === "tool.before_effect") {
        const { tool } = input;
        const path =
          tool.kind === "edit" || tool.kind === "write"
            ? relativeInside(this.workspace, tool.path)
            : undefined;
        if (path !== undefined) {
          this.recent.record(scope.sessionId, path, this.clock());
          if (this.views.has(scope.sessionId)) this.stale.add(scope.sessionId);
        }
      } else if (input.phase === "model.before_request" && this.stale.delete(scope.sessionId)) {
        await this.publish(occurrenceId, scope, config, "", true);
      }
    } catch (error) {
      process.stderr.write(`file-explorer: ${String(error).slice(0, 300)}\n`);
    }
    return UNCHANGED;
  }

  /** `/files [filter]`: shows the panel; the text filters the files. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > FILTER_BYTES)
    )
      throw new Error("Use /files [filter]");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error("The file explorer is turned off in its settings.");
    const view = this.viewOf(scope.sessionId);
    if (typeof argument === "string") {
      view.filter = argument.trim();
      view.offset = 0;
    }
    await this.publish(occurrenceId, scope, config, "", true);
    return { status: "shown" };
  }

  /** A choice, a typed filter or a press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const view = this.viewOf(scope.sessionId);
    let notice = "";
    let force = false;
    if (!config.enabled) notice = "The file explorer is turned off in its settings.";
    else if (value.kind === "choice" && nodeId === "tree") {
      const id = value.optionId;
      if (id.startsWith("more:"))
        notice = "That folder is larger than the list shows: type in the filter to find a file.";
      else if (resolveInside(this.workspace, id) === undefined)
        notice = "That path is no longer available.";
      else {
        // A folder opens or closes and leaves the selected file as it is; a file is selected.
        if (view.expanded.has(id)) view.expanded.delete(id);
        else if (lstatSafe(this.workspace, id)) view.expanded.add(id);
        else {
          view.selected = id;
          view.previewFrom = undefined;
        }
      }
    } else if (value.kind === "input" && nodeId === "filter") {
      view.filter = value.text.trim().slice(0, FILTER_BYTES);
      view.offset = 0;
    } else if (value.kind !== "press") notice = "Not changed: that action is not supported.";
    else if (nodeId === "refresh") force = true;
    else if (nodeId === "collapse") view.expanded.clear();
    else if (nodeId === "next") view.offset += config.rowsShown;
    else if (nodeId === "prev") view.offset -= config.rowsShown;
    else if (nodeId === "preview")
      view.previewFrom = view.previewFrom === undefined ? 0 : undefined;
    else if (nodeId === "pv-more") view.previewFrom = (view.previewFrom ?? 0) + config.previewLines;
    else if (nodeId === "pv-back")
      view.previewFrom = Math.max(0, (view.previewFrom ?? 0) - config.previewLines);
    else if (nodeId.startsWith("client:"))
      notice =
        "Your client does not run package buttons for the message or editor: turn on Plugins > Buttons that fill the message.";
    else notice = "That action is no longer available.";
    this.stale.delete(scope.sessionId);
    await this.publish(occurrenceId, scope, config, notice, force);
    return { status: notice.slice(0, 256) };
  }
}

/** Whether the path is a folder (a choice on a folder opens or closes it). */
function lstatSafe(workspace: string, rel: string): boolean {
  const absolute = resolveInside(workspace, rel);
  try {
    return absolute !== undefined && lstatSync(absolute).isDirectory();
  } catch {
    return false;
  }
}
