import { readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { locate, openDataset } from "./dataset.ts";
import { serialize, targetFor, writeExport, type ExportFormat } from "./exporter.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { Refusal } from "./infer.ts";
import { interactionsOf, plural } from "./nodes.ts";
import { panelChildren, type State, type View } from "./panel.ts";
import { treeAt, treeMatches } from "./panel-tree.ts";
import { run, statistics } from "./query.ts";
import { query as toolQuery } from "./tools.ts";

export type { Registration, Request } from "./host.ts";
export const VIEW_ID = "data-explorer";
export const IDLE = "Use /data <file> to explore a CSV, TSV, JSON, JSON Lines or SQLite file.";
const OFF = "data-explorer is turned off in its settings.";
const TITLE = "Data explorer";
const WRITE_MS = 120_000;
const SKIP = new Set(["node_modules", ".git"]);
const PARENT = /(?:\[(?:-?\d+|"(?:[^"\\]|\\.)*")\]|\.[A-Za-z_][A-Za-z0-9_]*)$/u;

/** `file`, `"file with spaces"` or either followed by a table name / records path. */
export function argumentsOf(text: string): { file: string; table: string } {
  const m = /^(?:"([^"]+)"|(\S+))\s*(.*)$/su.exec(text.trim());
  return { file: m?.[1] ?? m?.[2] ?? "", table: (m?.[3] ?? "").trim() };
}

/** Data files in the workspace (not in hidden or dependency folders), for the picker. */
export async function dataFiles(workspace: string, config: Configuration): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  const walk = async (folder: string, depth: number): Promise<void> => {
    if (depth > 6 || found.length >= config.maxFiles) return;
    let entries;
    try {
      entries = await readdir(join(workspace, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
      if (++visited > 5000 || found.length >= config.maxFiles) return;
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory() && !entry.name.startsWith(".") && !SKIP.has(entry.name))
        await walk(path, depth + 1);
      else if (
        entry.isFile() &&
        config.extensions.includes(extname(entry.name).slice(1).toLowerCase())
      )
        found.push(path);
    }
  };
  await walk("", 0);
  return found;
}

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly states = new Map<string, State>();
  private readonly host: Host;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registration: Registration,
    private readonly workspace: string,
  ) {
    this.host = new Host(instance, request);
  }

  async settings(occurrenceId: string, scope: { readonly configRevision: string }) {
    const known = this.configs.get(scope.configRevision);
    if (known) return known;
    const captured = await this.host.request("host.configuration.read", {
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

  private stateOf(sessionId: string): State {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        data: undefined,
        files: [],
        view: "table",
        filter: "",
        sort: undefined,
        page: 0,
        colStart: 0,
        detail: 0,
        answer: undefined,
        stats: undefined,
        notice: "",
        treePath: "$",
        treeFrom: 0,
        treeQuery: "",
      };
      if (this.states.size > 16) this.states.clear();
      this.states.set(sessionId, state);
    }
    return state;
  }

  /** Opens a file fresh: a new filter, sort, page and tree. */
  private async open(state: State, config: Configuration, file: string, table: string) {
    state.data = await openDataset(this.workspace, file, table, config);
    state.view = state.data.schema.columns.length > 0 ? "table" : "tree";
    Object.assign(state, {
      filter: "",
      sort: undefined,
      page: 0,
      colStart: 0,
      detail: 0,
      answer: undefined,
      stats: undefined,
      treePath: "$",
      treeFrom: 0,
      treeQuery: "",
    });
  }

  /** Brings the page the panel shows up to date, reopening a file that changed on disk. */
  private async refresh(state: State, config: Configuration) {
    const { data } = state;
    if (!data) return;
    try {
      if ((await locate(this.workspace, data.file)).signature !== data.signature) {
        const { filter, sort, view } = state;
        await this.open(state, config, data.file, data.table ?? "");
        Object.assign(state, { filter, sort, view });
      }
      if (state.view === "table" && state.data?.schema.columns.length)
        state.answer = await run(
          state.data,
          {
            filter: state.filter,
            sort: state.sort,
            offset: state.page * config.pageRows,
            limit: config.pageRows,
          },
          config,
        );
      else if (state.view === "columns" && !state.stats && state.data)
        state.stats = await statistics(state.data, config);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      state.notice = error.message;
    }
  }

  private async panel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const state = this.stateOf(scope.sessionId);
    const children = panelChildren(state, config);
    await this.host.publish(occurrenceId, scope, this.registration, VIEW_ID, {
      requiredInteractions: interactionsOf(children),
      fallback: state.notice === "" ? IDLE : state.notice,
      root: { kind: "group", nodeId: "data-explorer", label: TITLE, children },
    });
  }

  /** `/data [file [table]]`: opens the panel on a file, or on the list of data files in the workspace. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 600)
    )
      throw new Error("Use /data <file> [table or $.path]");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const state = this.stateOf(scope.sessionId);
    state.notice = "";
    const { file, table } = argumentsOf(typeof argument === "string" ? argument : "");
    state.files = await dataFiles(this.workspace, config);
    try {
      if (file !== "") await this.open(state, config, file, table);
      else if (state.files.length === 0)
        state.notice = `No ${config.extensions.join("/")} file in the workspace.`;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      state.notice = error.message;
    }
    await this.refresh(state, config);
    await this.panel(occurrenceId, scope, config);
    return { status: "shown" };
  }

  /** A typed field, a choice, a button. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const state = this.stateOf(scope.sessionId);
    state.notice = "";
    try {
      if (!config.enabled) state.notice = OFF;
      else if (value.kind === "input") this.typed(state, nodeId, value.text);
      else if (value.kind === "choice") await this.chose(state, config, nodeId, value.optionId);
      else if (value.kind === "press")
        state.notice = await this.pressed(occurrenceId, state, config, nodeId);
      else state.notice = "Not changed: that action is not supported.";
      if (config.enabled) await this.refresh(state, config);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      state.notice = error.message;
    }
    await this.panel(occurrenceId, scope, config);
    return { status: state.notice.slice(0, 256) };
  }

  private typed(state: State, nodeId: string, text: string) {
    if (nodeId === "filter") {
      state.filter = text.trim().slice(0, 1000);
      state.page = 0;
    } else if (nodeId === "tquery") {
      state.treeQuery = text.trim().slice(0, 400);
      if (state.data && state.treeQuery !== "") {
        const matches = treeMatches(state.data, state.treeQuery);
        if (typeof matches === "string") state.notice = matches;
      }
    } else state.notice = "That field is no longer available.";
  }

  private async chose(state: State, config: Configuration, nodeId: string, id: string) {
    const { data } = state;
    const at = Number(id);
    if (nodeId === "file") {
      const file = state.files[at];
      if (!file) throw new Refusal("That file moved: run /data again.");
      await this.open(state, config, file, "");
    } else if (nodeId === "table" && data) await this.open(state, config, data.file, id);
    else if (nodeId === "view") {
      if (id !== "table" && id !== "columns" && id !== "tree")
        throw new Refusal("That view is not available.");
      state.view = id satisfies View;
      state.colStart = 0;
    } else if (nodeId === "sort" && data) {
      const column = data.schema.columns[at];
      state.sort =
        column === undefined
          ? undefined
          : { column: at, descending: state.sort?.descending ?? false };
      state.page = 0;
    } else if (nodeId === "detail") state.detail = at;
    else if ((nodeId === "open" || nodeId === "jump") && data?.hasValue) {
      const hit =
        nodeId === "open"
          ? treeAt(data, state).children[at]
          : (() => {
              const found = treeMatches(data, state.treeQuery);
              return typeof found === "string" ? undefined : found[at];
            })();
      if (!hit) throw new Refusal("That node moved: pick again.");
      Object.assign(state, { treePath: hit.path, treeFrom: 0, treeQuery: "" });
    } else throw new Refusal("That choice is no longer available.");
  }

  private async pressed(occurrenceId: string, state: State, config: Configuration, nodeId: string) {
    const { data } = state;
    if (nodeId === "sort:direction" && state.sort) {
      state.sort = { ...state.sort, descending: !state.sort.descending };
      state.page = 0;
    } else if (nodeId === "prev") state.page = Math.max(0, state.page - 1);
    else if (nodeId === "next") state.page++;
    else if (nodeId === "columns:prev" || nodeId === "columns:next") {
      const step = state.view === "columns" ? config.pageRows : config.maxColumns;
      state.colStart = Math.max(0, state.colStart + (nodeId === "columns:prev" ? -step : step));
    } else if (nodeId === "tree:prev")
      state.treeFrom = Math.max(0, state.treeFrom - config.treeRows);
    else if (nodeId === "tree:next") state.treeFrom += config.treeRows;
    else if (nodeId === "up" && data?.hasValue) {
      state.treePath = state.treePath.replace(PARENT, "") || "$";
      state.treeFrom = 0;
    } else if (nodeId === "usetable" && data?.hasValue)
      await this.open(state, config, data.file, treeAt(data, state).node.path);
    else if (nodeId === "export:csv" || nodeId === "export:json")
      return this.export(occurrenceId, state, config, nodeId === "export:csv" ? "csv" : "json");
    else return "That action is no longer available.";
    return "";
  }

  /** Writes the filtered (and sorted) rows to a new file through approved workspace writes. */
  private async export(
    occurrenceId: string,
    state: State,
    config: Configuration,
    format: ExportFormat,
  ) {
    const { data } = state;
    if (!data) return "Open a file first.";
    const answer = await run(
      data,
      { filter: state.filter, sort: state.sort, offset: 0, limit: config.exportMaxRows },
      config,
    );
    if (answer.rows.length === 0) return "No row matches: nothing to export.";
    const text = serialize(data, answer.rows, format, config.exportMaxKiB * 1024);
    const path = await targetFor(this.workspace, data, format, config);
    const effect = (spec: PluginHostEffectSpec) => this.host.effect(occurrenceId, spec, WRITE_MS);
    const writes = await writeExport(
      this.workspace,
      path,
      text.lines,
      config.exportChunkKiB * 1024,
      effect,
    );
    const left = answer.matches - text.count;
    return `Exported ${plural(text.count, "row")} to ${path} in ${plural(writes, "write")}.${left > 0 ? ` ${plural(left, "matching row")} left out: the export limits (exportMaxRows, exportMaxKiB) were reached.` : ""}`.slice(
      0,
      500,
    );
  }

  /** `data.query`: the matching rows, read-only and bounded. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "data.query") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    return (await toolQuery(this.workspace, input, config)) as unknown as PluginHostJson;
  }
}
