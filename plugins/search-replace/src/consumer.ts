import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { configuration, type Configuration } from "./config.ts";
import { Host, type Registration, type Request } from "./host.ts";
import { diffBudget, interactionsOf, pageOf, panelChildren, type State } from "./panel.ts";
import { apply, diffText, replaceText, type Replacement } from "./replace.ts";
import { compile, MAX_PATTERN, Refusal, search, type Query } from "./search.ts";
import { askOf, table } from "./tools.ts";

export type { Registration, Request } from "./host.ts";
export const VIEW_ID = "search-replace";
export const IDLE = "Use /grep to search the workspace, and replace what you find.";
const OFF = "search-replace is turned off in its settings.";
const WRITE_MS = 120_000;
const USAGE = `Use /grep [text to find]`;
const TITLE = "Search and replace";

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export class Consumer {
  private readonly configs = new Map<string, Configuration>();
  private readonly states = new Map<string, State>();
  private readonly host: Host;

  constructor(
    readonly instance: PluginHostInstance,
    request: Request,
    private readonly registration: Registration,
    private readonly workspace: string,
    private readonly drawn: { readonly diff: boolean } = { diff: true },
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

  private stateOf(sessionId: string, config: Configuration): State {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        query: "",
        include: "",
        exclude: "",
        replace: "",
        regex: config.defaultRegex,
        caseSensitive: config.defaultCase,
        wholeWord: config.defaultWord,
        replacing: config.replaceOpen,
        filters: config.filtersOpen,
        page: 0,
        skipped: new Set(),
        found: undefined,
        notice: "",
      };
      this.states.set(sessionId, state);
    }
    return state;
  }

  private queryOf = (state: State): Query => ({
    pattern: state.query,
    regex: state.regex,
    caseSensitive: state.caseSensitive,
    wholeWord: state.wholeWord,
    include: state.include,
    exclude: state.exclude,
  });

  /** Searches again for what the panel holds; a request that cannot run becomes the notice. */
  private async run(state: State, config: Configuration) {
    state.page = 0;
    state.skipped.clear();
    state.found = undefined;
    if (state.query === "") return;
    try {
      state.found = await search(this.workspace, this.queryOf(state), config);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      state.notice = error.message;
    }
  }

  /** The diff each file of the page would get, for the person to look at before replacing. */
  private async diffs(state: State, config: Configuration) {
    const out = new Map<string, string>();
    const { found } = state;
    if (!found || !state.replacing || found.files.length === 0) return out;
    const { from } = pageOf(found, state, config);
    const files = found.files.slice(from, from + config.filesShown);
    const re = compile(this.queryOf(state));
    const replacement: Replacement = { text: state.replace, literal: !state.regex };
    for (const file of files) {
      try {
        const text = (await readFile(join(this.workspace, file.path))).toString("utf8");
        const edited = replaceText(re, text, replacement, config.maxLineChars);
        out.set(
          file.path,
          edited.changes.length === 0
            ? "No change: the file no longer matches or the replacement is the same."
            : diffText(edited, diffBudget(config, files.length)),
        );
      } catch {
        out.set(file.path, "The file could not be read.");
      }
    }
    return out;
  }

  private async panel(occurrenceId: string, scope: PluginHostScope, config: Configuration) {
    const state = this.stateOf(scope.sessionId, config);
    const children = panelChildren({
      config,
      state,
      diffs: await this.diffs(state, config),
      drawnDiff: this.drawn.diff,
    });
    await this.host.publish(occurrenceId, scope, this.registration, VIEW_ID, {
      requiredInteractions: interactionsOf(children),
      fallback: state.notice === "" ? IDLE : state.notice,
      root: { kind: "group", nodeId: "search-replace", label: TITLE, children },
    });
  }

  /** `/grep [text]`: opens the panel, searching for the text when there is some. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > MAX_PATTERN)
    )
      throw new Error(USAGE);
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const state = this.stateOf(scope.sessionId, config);
    state.notice = "";
    const text = typeof argument === "string" ? argument.trim() : "";
    if (text !== "") state.query = text;
    await this.run(state, config);
    await this.panel(occurrenceId, scope, config);
    return { status: "shown" };
  }

  /** A typed field, a toggle, a page, a file's checkbox, Open or Replace. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.settings(occurrenceId, scope);
    const state = this.stateOf(scope.sessionId, config);
    state.notice = "";
    if (!config.enabled) state.notice = OFF;
    else if (value.kind === "input") await this.typed(state, config, nodeId, value.text);
    else if (value.kind === "choice" && nodeId.startsWith("open:"))
      state.notice = await this.open(occurrenceId, state, nodeId.slice(5), value.optionId);
    else if (value.kind === "press")
      state.notice = await this.pressed(occurrenceId, state, config, nodeId);
    else state.notice = "Not changed: that action is not supported.";
    await this.panel(occurrenceId, scope, config);
    return { status: state.notice.slice(0, 256) };
  }

  private async typed(state: State, config: Configuration, nodeId: string, raw: string) {
    const text = raw.slice(0, MAX_PATTERN);
    if (nodeId === "replace") state.replace = text;
    else if (nodeId === "query" || nodeId === "include" || nodeId === "exclude") {
      state[nodeId] = nodeId === "query" ? text.trim() : text.trim().slice(0, 200);
      await this.run(state, config);
    } else state.notice = "That field is no longer available.";
  }

  private async pressed(
    occurrenceId: string,
    state: State,
    config: Configuration,
    nodeId: string,
  ): Promise<string> {
    if (nodeId === "toggle:regex" || nodeId === "toggle:case" || nodeId === "toggle:word") {
      if (nodeId === "toggle:regex") state.regex = !state.regex;
      else if (nodeId === "toggle:case") state.caseSensitive = !state.caseSensitive;
      else state.wholeWord = !state.wholeWord;
      await this.run(state, config);
    } else if (nodeId === "toggle:replace") state.replacing = !state.replacing;
    else if (nodeId === "toggle:filters") state.filters = !state.filters;
    else if (nodeId === "prev") state.page = Math.max(0, state.page - 1);
    else if (nodeId === "next") state.page++;
    else if (nodeId.startsWith("pick:")) {
      const file = state.found?.files[Number(nodeId.slice(5))];
      if (!file) return "That file moved: search again.";
      if (!state.skipped.delete(file.path)) state.skipped.add(file.path);
    } else if (nodeId === "apply") return this.replace(occurrenceId, state, config);
    else return "That action is no longer available.";
    return state.notice;
  }

  private async open(occurrenceId: string, state: State, index: string, line: string) {
    const file = state.found?.files[Number(index)];
    const at = Number(line);
    if (!file || !Number.isInteger(at) || !file.hits.some((hit) => hit.line === at))
      return "That file moved: search again.";
    const result = await this.host.effect(occurrenceId, {
      kind: "workspace.open",
      path: file.path,
      line: at,
    });
    return (result as { status?: unknown } | null)?.status === "requested"
      ? `Opened ${file.path}:${at} in the editor.`
      : `No editor is available in your client: ${file.path}:${at}`;
  }

  /** Replaces in every selected file; the host shows each file's diff and asks. */
  private async replace(occurrenceId: string, state: State, config: Configuration) {
    if (!state.replacing || !state.found) return "Turn Replace on and search first.";
    const paths = state.found.files
      .filter((file) => !state.skipped.has(file.path))
      .map((file) => file.path);
    if (paths.length === 0) return "No file is selected.";
    const replacement: Replacement = { text: state.replace, literal: !state.regex };
    const effect = (spec: PluginHostEffectSpec) => this.host.effect(occurrenceId, spec, WRITE_MS);
    let done;
    try {
      done = await apply(
        this.workspace,
        paths,
        compile(this.queryOf(state)),
        replacement,
        config,
        effect,
      );
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return error.message;
    }
    await this.run(state, config);
    return [
      done.files > 0
        ? `Replaced ${plural(done.matches, "match", "matches")} in ${plural(done.files, "file")}.`
        : "Nothing was written.",
      ...done.notes,
    ]
      .join(" ")
      .slice(0, 500);
  }

  /** `search.text`: the matching lines, read-only and bounded. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (tool !== "search.text") throw new Error("Unknown tool");
    const config = await this.settings(occurrenceId, scope);
    if (!config.enabled) throw new Error(OFF);
    const ask = askOf(input, config);
    return table(
      await search(this.workspace, ask.query, config),
      ask.limit,
    ) as unknown as PluginHostJson;
  }
}
