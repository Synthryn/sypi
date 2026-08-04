/**
 * sypi-ext/picker — the /extensions board content.
 *
 * A two-pane picker in the settings-selector wide layout: the extension list
 * in the sidebar and a description pane for the selected entry on the right
 * (divider between, focused pane accented while the receded pane faints).
 * Narrow terminals stack the list over the pane instead.
 *
 * The pane shows the model-context token delta each extension costs: extension
 * tools ride the provider tools block on every request, so an installed
 * extension with registered tools pays their schema tokens per request, and
 * that cost is cacheable. Commands and renderers contribute nothing. The count
 * is measured from the live tool registry (see {@link measureTokenFacts}) for
 * installed extensions; a catalog entry without installed code shows "—"
 * rather than an invented number.
 *
 * Install confirmation lives inside the picker: Enter on an available row
 * switches the pane to an inline confirm step (requirement disclosure and
 * integrity stay visible), and accepting runs the install with a staged
 * progress bar in the pane. Mouse taps follow the keyboard flow on narrow
 * layouts, where a row is a row.
 */
import { estimateTokens } from "@synthryn/sypi-ai/compat";
import type { KeyValueRow, ThemeColor, ToolInfo } from "@synthryn/sypi-coding-agent";
import {
  fillMeter,
  FRAME_GLYPHS,
  getSelectListTheme,
  keyValue,
  padTo,
  rowBudget,
  span,
  spinnerFrame,
  truncateToWidth,
} from "@synthryn/sypi-coding-agent";
import type {
  Component,
  RenderContext,
  SelectItem,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { getKeybindings, SelectList } from "@synthryn/sypi-tui";
import { resolve } from "node:path";
import type { ExtensionRequirement, IndexEntry } from "./catalog.ts";
import { isRemoteSource, searchIndex } from "./catalog.ts";

/** Standard column layout for anchored boards and pickers (board.ts BOARD_LAYOUT). */
const BOARD_LAYOUT = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 48 };
const BOARD_MAX_VISIBLE = rowBudget();
const SQ = FRAME_GLYPHS.square;

/** Row → visible list index (board.ts selectListHitTest, inlined to stay SDK-only). */
function selectListHitTest(
  row: number,
  selectedIndex: number,
  count: number,
  maxVisible: number,
): number | undefined {
  if (count <= 0 || row < 0) return undefined;
  const startIndex = Math.max(
    0,
    Math.min(selectedIndex - Math.floor(maxVisible / 2), Math.max(0, count - maxVisible)),
  );
  const visibleCount = Math.min(maxVisible, count);
  if (row >= visibleCount) return undefined;
  const index = startIndex + row;
  return index < count ? index : undefined;
}

/** Hit-testable region interface (core/tui/mouse.ts, inlined to stay SDK-only). */
interface MouseRegionTarget {
  hitTest(row: number): number | undefined;
  scrollBy(delta: -1 | 1): void;
  hover(index: number): void;
  activate(index: number): void;
}

/** The column count below which the picker stacks instead of splitting. */
const WIDE_MIN_COLUMNS = 56;
/** The sidebar column budget, clamped against the live width. */
const SIDEBAR_FRACTION = 0.3;
const SIDEBAR_MIN = 18;
const SIDEBAR_MAX = 30;
/** Rows the picker spends above the list before the first item row. */
const HEADER_ROWS = 2;
/** Tool names shown in full in the pane before the remainder collapses. */
const TOOL_NAMES_SHOWN = 6;
/** Progress tick: drives the spinner and the repaint request while installing. */
const INSTALL_TICK_MS = 120;

/** Colouring function handed to the board (theme-bound or an identity test double). */
export type Fg = (color: ThemeColor, text: string) => string;

/** One install-flow stage; each maps to a progress percent and a label. */
export type InstallStage = "check" | "write" | "fetch" | "enable" | "done";

const STAGE_LABEL: Readonly<Record<InstallStage, string>> = {
  check: "checking source",
  write: "writing install list",
  fetch: "fetching package",
  enable: "enabling in profile",
  done: "done",
};

const STAGE_PERCENT: Readonly<Record<InstallStage, number>> = {
  check: 5,
  write: 25,
  fetch: 60,
  enable: 85,
  done: 100,
};

/** A row the board shows: an index entry plus whether it is installed today. */
export interface PickerRow {
  readonly entry: IndexEntry;
  readonly source: string;
  readonly installed: boolean;
}

/** The result the board resolves with; undefined means dismissed. */
export interface PickerResult {
  readonly source: string;
  readonly message: string;
  readonly ok: boolean;
}

/**
 * The measured model-context cost of one installed source. `tokens` is
 * undefined when the source cannot be attributed to any registered tool —
 * the pane shows "—" rather than a guessed number.
 */
export interface TokenFact {
  readonly tokens: number | undefined;
  readonly tools: readonly string[];
}

/** Install runs with staged progress reported through this seam. */
export type PerformInstall = (
  row: PickerRow,
  onStage: (stage: InstallStage) => void,
) => Promise<{ readonly message: string; readonly ok: boolean }>;

/** Removal is synchronous; the message becomes the board's receipt. */
export type PerformRemove = (row: PickerRow) => { readonly message: string; readonly ok: boolean };

/**
 * The requirement disclosure shown at install time. Kept here, not as a
 * separate dialog, so the picker's inline confirm can render it while the
 * dependencies and integrity stay visible next to the allow action.
 */
export function requirementDisclosure(
  source: string,
  requirements: readonly ExtensionRequirement[] | undefined,
): string {
  if (requirements === undefined) {
    return `No catalog metadata is available for ${source}, so its external requirements are unknown. It will run with your user privileges.`;
  }
  const declared =
    requirements.length === 0
      ? "none declared"
      : requirements.map(({ kind, name }) => `${kind}: ${name}`).join(", ");
  return `Declared external requirements: ${declared}. It will run with your user privileges.`;
}

/**
 * The provider-wire shape one extension tool rides in the tools block:
 * `{name, description, input_schema}` with the legacy `{type, properties,
 * required}` schema. Measured with the same estimator the agent uses.
 */
export function toolWireTokens(
  tool: Pick<ToolInfo, "name" | "description" | "parameters">,
): number {
  const schema = tool.parameters as { properties?: unknown; required?: unknown };
  const wire = {
    name: tool.name,
    description: tool.description,
    input_schema: {
      type: "object",
      properties: schema.properties ?? {},
      required: schema.required ?? [],
    },
  };
  return estimateTokens(JSON.stringify(wire));
}

function normalizeSlashes(path: string): string {
  return path.replaceAll("\\", "/");
}

/** The `/node_modules/<name>/` fragment an installed package's tool paths carry. */
function packagePathFragment(name: string): string {
  return `/node_modules/${name}/`;
}

/** The bare package name of an `npm:` source spec, or undefined. */
function npmPackageName(source: string): string | undefined {
  if (!source.startsWith("npm:")) return undefined;
  const name = source.slice("npm:".length);
  const at = name.lastIndexOf("@");
  return at > 0 ? name.slice(0, at) : name;
}

/**
 * Path predicates that attribute a registered tool to an installed source:
 * the indexed package name (and the npm source's own name, when different)
 * via their node_modules fragments, plus the resolved directory for a local
 * source. A predicate list is never empty for an indexed row.
 */
function toolPathPredicates(row: PickerRow): Array<(path: string) => boolean> {
  const predicates: Array<(path: string) => boolean> = [];
  const indexed = packagePathFragment(row.entry.extension);
  predicates.push((path) => normalizeSlashes(path).includes(indexed));
  const npm = npmPackageName(row.source);
  if (npm !== undefined && npm !== row.entry.extension) {
    const fragment = packagePathFragment(npm);
    predicates.push((path) => normalizeSlashes(path).includes(fragment));
  }
  if (!isRemoteSource(row.source)) {
    const dir = normalizeSlashes(resolve(row.source));
    predicates.push((path) => normalizeSlashes(path).startsWith(dir));
  }
  return predicates;
}

/**
 * Measure each installed row's model-context cost from the live tool
 * registry. Rows without installed code get no fact (the pane shows "—");
 * an installed source with no attributable tools costs zero.
 */
export function measureTokenFacts(
  rows: readonly PickerRow[],
  tools: readonly ToolInfo[],
): ReadonlyMap<string, TokenFact> {
  const facts = new Map<string, TokenFact>();
  for (const row of rows) {
    if (!row.installed) continue;
    const owned = tools.filter((tool) =>
      toolPathPredicates(row).some((matches) => matches(tool.sourceInfo.path)),
    );
    facts.set(row.source, {
      tokens: owned.reduce((sum, tool) => sum + toolWireTokens(tool), 0),
      tools: owned.map((tool) => tool.name),
    });
  }
  return facts;
}

export interface ExtensionPickerOptions {
  readonly rows: readonly PickerRow[];
  readonly tokenFacts: ReadonlyMap<string, TokenFact>;
  readonly fg: Fg;
  readonly requestRender: () => void;
  readonly done: (result: PickerResult | undefined) => void;
  readonly performInstall: PerformInstall;
  readonly performRemove: PerformRemove;
  /** Injectable clock so tests render a stable spinner frame. */
  readonly now?: () => number;
}

/**
 * The picker's state machine. Browse shows the two panes; Enter on an
 * available row enters the inline confirm step; accepting starts the install
 * with staged progress. Esc/q walk back a step at a time and close at the
 * browse list.
 */
export class ExtensionPicker implements Component {
  private list: SelectList;
  private items: SelectItem[];
  private readonly rows: readonly PickerRow[];
  private readonly tokenFacts: ReadonlyMap<string, TokenFact>;
  private readonly fg: Fg;
  private readonly requestRender: () => void;
  private readonly done: (result: PickerResult | undefined) => void;
  private readonly performInstall: PerformInstall;
  private readonly performRemove: PerformRemove;
  private readonly now: () => number;

  private mode: "browse" | "confirm" | "installing" = "browse";
  private focus: "list" | "pane" = "list";
  private layout: "wide" | "narrow" = "wide";
  private selectedName: string;
  private listIndex = 0;
  /** The live search filter; typing filters the list, esc clears it. */
  private searchQuery = "";
  private confirmAction: 0 | 1 = 0;
  private installStage: InstallStage = "check";
  private installStartedAt = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;
  /** Rows the list actually occupied last render (narrow mouse hit-testing). */
  private lastListRows = 0;

  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleLayerInput(event),
  };

  /** Tap-to-activate for the centered board; row-accurate only when stacked. */
  readonly mouseTarget: MouseRegionTarget = {
    hitTest: (row) => this.mouseHitTest(row),
    scrollBy: (delta) => this.moveListBy(delta),
    hover: (index) => this.selectListIndex(index),
    activate: (index) => this.activateListIndex(index),
  };

  constructor(options: ExtensionPickerOptions) {
    this.rows = options.rows;
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.requestRender = options.requestRender;
    this.done = options.done;
    this.performInstall = options.performInstall;
    this.performRemove = options.performRemove;
    this.now = options.now ?? Date.now;
    this.items = [];
    this.selectedName = "";
    this.list = new SelectList([], BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
    this.attachListHandlers();
    this.rebuildList();
  }

  private attachListHandlers(): void {
    this.list.onSelectionChange = (item) => {
      this.selectedName = item.value;
      this.listIndex = Math.max(
        0,
        this.items.findIndex((candidate) => candidate.value === item.value),
      );
    };
    this.list.onSelect = (item) => this.activateRow(item.value);
    this.list.onCancel = (): void => this.done(undefined);
  }

  /**
   * Rebuild the sidebar items from the rows the current search query leaves.
   * Search runs over the v2 indexable fields (name, summary, category,
   * tags) via {@link searchIndex}.
   */
  private rebuildList(): void {
    const query = this.searchQuery.trim();
    const entries = searchIndex(
      { version: 2, extensions: this.rows.map((row) => row.entry) },
      query,
    );
    const matches = new Set(entries.map((entry) => entry.name));
    this.items = this.rows
      .filter((row) => matches.has(row.entry.name))
      .map((row) => ({
        value: row.entry.name,
        label: `${row.installed ? "installed" : "available"}  ${row.entry.name}`,
        description: row.entry.summary,
      }));
    this.list = new SelectList(this.items, BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
    this.attachListHandlers();
    this.selectedName = this.items[0]?.value ?? "";
    this.listIndex = 0;
  }

  private handleLayerInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (this.mode === "browse" && this.focus === "list") this.list.inputLayer.handleInput(event);
  }

  private selectedRow(): PickerRow | undefined {
    return this.rows.find((row) => row.entry.name === this.selectedName);
  }

  private activateRow(name: string): void {
    const row = this.rows.find((candidate) => candidate.entry.name === name);
    if (row === undefined) return;
    if (row.installed) {
      this.completeRemove(row);
      return;
    }
    this.mode = "confirm";
    this.confirmAction = 0;
    this.focus = "pane";
  }

  private completeRemove(row: PickerRow): void {
    const result = this.performRemove(row);
    this.done({ source: row.source, message: result.message, ok: result.ok });
  }

  private async startInstall(row: PickerRow): Promise<void> {
    this.mode = "installing";
    this.installStage = "check";
    this.installStartedAt = this.now();
    this.ticker = setInterval(() => this.requestRender(), INSTALL_TICK_MS);
    this.ticker.unref?.();
    try {
      const result = await this.performInstall(row, (stage) => {
        this.installStage = stage;
        this.requestRender();
      });
      this.stopTicker();
      this.done({ source: row.source, message: result.message, ok: result.ok });
    } catch (error: unknown) {
      this.stopTicker();
      this.done({
        source: row.source,
        message: `ext install failed for ${row.source}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        ok: false,
      });
    }
  }

  private stopTicker(): void {
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
  }

  handleInput(data: string): void {
    // Bare "q" closes the board from an empty search, as it always has; once
    // a search is active it is an ordinary search character.
    const key = data === "q" && this.searchQuery === "" ? "\u001b" : data;
    switch (this.mode) {
      case "installing":
        return;
      case "confirm":
        this.handleConfirmKey(key);
        return;
      case "browse":
        this.handleBrowseKey(key);
        return;
    }
  }

  private handleConfirmKey(key: string): void {
    const kb = getKeybindings();
    if (key === "\t" || key === "\u001b[Z" || kb.matches(key, "tui.select.cancel")) {
      this.mode = "browse";
      this.focus = "list";
      return;
    }
    if (kb.matches(key, "tui.select.up")) {
      this.confirmAction = 1;
      return;
    }
    if (kb.matches(key, "tui.select.down")) {
      this.confirmAction = 0;
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      const row = this.selectedRow();
      if (row === undefined) return;
      if (this.confirmAction === 0) void this.startInstall(row);
      else {
        this.mode = "browse";
        this.focus = "list";
      }
    }
  }

  private handleBrowseKey(key: string): void {
    const kb = getKeybindings();
    if (this.focus === "list") {
      if (key === "\t" || key === "\u001b[Z" || key === "\u001b[C") {
        this.focus = "pane";
        return;
      }
      if (kb.matches(key, "tui.select.cancel")) {
        if (this.searchQuery !== "") {
          this.searchQuery = "";
          this.rebuildList();
          this.requestRender();
          return;
        }
        this.done(undefined);
        return;
      }
      if (key === "\b" || key === "\u007f") {
        if (this.searchQuery !== "") {
          this.searchQuery = this.searchQuery.slice(0, -1);
          this.rebuildList();
          this.requestRender();
        }
        return;
      }
      if (this.isSearchCharacter(key)) {
        this.searchQuery += key;
        this.rebuildList();
        this.requestRender();
        return;
      }
      this.list.handleInput(key);
      return;
    }
    if (key === "\t" || key === "\u001b[Z" || key === "\u001b[D") {
      this.focus = "list";
      return;
    }
    if (kb.matches(key, "tui.select.cancel")) {
      this.focus = "list";
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      const row = this.selectedRow();
      if (row === undefined) return;
      if (row.installed) this.completeRemove(row);
      else {
        this.mode = "confirm";
        this.confirmAction = 0;
        this.focus = "pane";
      }
    }
  }

  /** A printable character appends to the search; control sequences pass on. */
  private isSearchCharacter(key: string): boolean {
    if (key.length !== 1) return false;
    const code = key.charCodeAt(0);
    return code > 31 && code !== 127;
  }

  private selectListIndex(index: number): void {
    this.list.setSelectedIndex(index);
    this.listIndex = Math.max(0, Math.min(index, this.items.length - 1));
  }

  private moveListBy(delta: -1 | 1): void {
    if (this.items.length === 0) return;
    this.selectListIndex((this.listIndex + delta + this.items.length) % this.items.length);
  }

  private activateListIndex(index: number): void {
    const item = this.items[index];
    if (item === undefined) return;
    this.selectListIndex(index);
    this.activateRow(item.value);
  }

  /** Row → item index only in the stacked layout, where every row is a list row. */
  private mouseHitTest(row: number): number | undefined {
    if (this.mode !== "browse" || this.layout !== "narrow") return undefined;
    const local = row - HEADER_ROWS;
    if (local < 0 || local >= this.lastListRows) return undefined;
    return selectListHitTest(local, this.listIndex, this.items.length, BOARD_MAX_VISIBLE);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  dispose(): void {
    this.stopTicker();
  }

  render(width: number, _context?: RenderContext): string[] {
    return width < WIDE_MIN_COLUMNS ? this.renderNarrow(width) : this.renderWide(width);
  }

  private renderWide(width: number): string[] {
    this.layout = "wide";
    const sidebarWidth = Math.min(
      SIDEBAR_MAX,
      Math.max(SIDEBAR_MIN, Math.floor(width * SIDEBAR_FRACTION)),
    );
    const contentWidth = Math.max(16, width - sidebarWidth - 3);
    const inList = this.focus === "list";
    const header = [this.paneLabelsRow(sidebarWidth, contentWidth, inList), ""];
    const bodyRows = Math.max(1, viewportRows() - header.length - 2);
    const listLines = this.list.render(sidebarWidth);
    const paneLines = this.renderPane(contentWidth);
    this.lastListRows = Math.min(listLines.length, bodyRows);
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = inList ? (listLines[index] ?? "") : this.faintPaneLine(listLines[index] ?? "");
      const right = inList ? this.faintPaneLine(paneLines[index] ?? "") : (paneLines[index] ?? "");
      body.push(`${padTo(left, sidebarWidth)} ${SQ.v} ${right}`);
    }
    return [...header, ...body, "", this.footer()];
  }

  private renderNarrow(width: number): string[] {
    this.layout = "narrow";
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const header = [this.fg("accent", truncateToWidth(`extensions · ${headline}`, width, "")), ""];
    const footer = this.footer();
    const bodyRows = Math.max(1, viewportRows() - header.length - 2);
    const listLines = this.list.render(width);
    const paneLines = this.renderPane(width);
    const listRows = Math.max(3, bodyRows - paneLines.length - 1);
    const shownList = listLines.slice(0, listRows);
    this.lastListRows = shownList.length;
    const body = [...shownList];
    if (paneLines.length > 0) {
      body.push(this.fg("dim", SQ.h.repeat(width)));
      body.push(...paneLines.slice(0, Math.max(0, bodyRows - shownList.length - 1)));
    }
    return [...header, ...body, "", footer];
  }

  /**
   * Pane anchor row: names each half of the split and marks the focused side
   * with the accent token; the receded side falls to dim, matching the
   * settings selector's focus-at-a-glance cue.
   */
  private paneLabelsRow(sidebarWidth: number, contentWidth: number, inList: boolean): string {
    const left = inList ? this.fg("accent", "extensions") : this.fg("dim", "extensions");
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const right = inList
      ? this.fg("dim", truncateToWidth(headline, contentWidth, ""))
      : this.fg("accent", truncateToWidth(headline, contentWidth, ""));
    return `${padTo(left, sidebarWidth)} ${SQ.v} ${right}`;
  }

  /**
   * Recede one pane line with SGR faint, re-arming after every reset an inner
   * colour carries. Mirrors the settings selector's two-pane washout.
   */
  private faintPaneLine(line: string): string {
    if (line === "") return line;
    const rearmed = line
      .replaceAll("\x1b[0m", "\x1b[0m\x1b[2m")
      .replaceAll("\x1b[22m", "\x1b[22m\x1b[2m");
    return `\x1b[2m${rearmed}\x1b[22m`;
  }

  private renderPane(width: number): string[] {
    const row = this.selectedRow();
    if (row === undefined) return [];
    switch (this.mode) {
      case "confirm":
        return this.renderConfirm(row, width);
      case "installing":
        return this.renderInstalling(row, width);
      case "browse":
        return this.renderInfo(row, width);
    }
  }

  private renderInfo(row: PickerRow, width: number): string[] {
    const fact = this.tokenFacts.get(row.source);
    const fields: KeyValueRow[] = [
      {
        label: span("dim", "status"),
        value: span("dim", row.installed ? "installed" : "available"),
      },
      {
        label: span("dim", "core"),
        value: span("dim", row.entry.core === true ? "core - ships in product" : "optional"),
      },
      { label: span("dim", "source"), value: span("dim", row.source) },
      { label: span("dim", "summary"), value: span("dim", row.entry.summary) },
      ...(row.entry.category === undefined
        ? []
        : [{ label: span("dim", "category"), value: span("dim", row.entry.category) }]),
      { label: span("dim", "context cost"), value: span("dim", this.costText(fact, row.entry)) },
      { label: span("dim", "extension api"), value: span("dim", row.entry.extensionApi) },
      { label: span("dim", "tools"), value: span("dim", this.toolsText(fact)) },
      {
        label: span("dim", "requirements"),
        value: span("dim", requirementsText(row.entry.requirements)),
      },
      ...(row.entry.homepage === undefined
        ? []
        : [{ label: span("dim", "homepage"), value: span("dim", row.entry.homepage) }]),
      ...(row.entry.docs === undefined
        ? []
        : [{ label: span("dim", "docs"), value: span("dim", row.entry.docs) }]),
    ];
    const lines = [
      this.fg(
        "accent",
        truncateToWidth(`${row.entry.core === true ? "core " : ""}${row.entry.name}`, width, ""),
      ),
    ];
    lines.push(...keyValue(fields, this.fg, { gap: 2 })(width));
    lines.push(this.fg("dim", this.costNote(fact, row.entry)));
    lines.push("");
    const action = row.installed ? "remove" : "install";
    lines.push(
      this.focus === "pane" ? this.fg("accent", `› ${action}`) : this.fg("dim", `  ${action}`),
    );
    return lines;
  }

  private renderConfirm(row: PickerRow, width: number): string[] {
    const lines = [this.fg("accent", truncateToWidth(`install ${row.entry.name}`, width, ""))];
    lines.push("");
    lines.push(
      ...keyValue(
        [
          {
            label: span("dim", "requirements"),
            value: span("dim", requirementDisclosure(row.source, row.entry.requirements)),
          },
        ],
        this.fg,
        { gap: 2 },
      )(width),
    );
    const integrity = row.entry.source.kind === "remote" ? row.entry.source.integrity : undefined;
    if (integrity !== undefined) lines.push(this.fg("dim", `integrity: ${integrity}`));
    lines.push("");
    lines.push(this.confirmLine("install now", 0));
    lines.push(this.confirmLine("cancel", 1));
    return lines;
  }

  private renderInstalling(row: PickerRow, width: number): string[] {
    const percent = STAGE_PERCENT[this.installStage];
    const barWidth = Math.max(8, Math.min(24, width - 14));
    const bar = fillMeter(percent / 100, barWidth);
    const frame = spinnerFrame(Math.floor((this.now() - this.installStartedAt) / INSTALL_TICK_MS));
    const status = `${bar} ${String(percent).padStart(3, " ")}% ${frame} ${STAGE_LABEL[this.installStage]}`;
    return [
      this.fg("accent", truncateToWidth(`installing ${row.entry.name}`, width, "")),
      "",
      this.fg("text", truncateToWidth(status, width, "")),
      "",
      this.fg("dim", "install in progress - esc cannot cancel"),
    ];
  }

  private confirmLine(label: string, action: 0 | 1): string {
    return this.confirmAction === action
      ? this.fg("accent", `› ${label}`)
      : this.fg("dim", `  ${label}`);
  }

  private costText(fact: TokenFact | undefined, entry: IndexEntry): string {
    if (fact !== undefined && fact.tokens !== undefined) return `~${fact.tokens} tok/request`;
    if (fact === undefined && entry.tokenCost !== undefined)
      return `~${entry.tokenCost} tok/request (listing)`;
    return "—";
  }

  private costNote(fact: TokenFact | undefined, entry: IndexEntry): string {
    if (fact === undefined) {
      return entry.tokenCost === undefined
        ? "not installed - no code to measure"
        : "catalog estimate from registered tool schemas; live cost measured when installed";
    }
    if (fact.tokens === undefined) return "installed but unmeasurable - no attributable tools";
    if (fact.tools.length === 0) return "no tools registered - commands cost nothing";
    return "always-on tool cost per request; cacheable";
  }

  private toolsText(fact: TokenFact | undefined): string {
    if (fact === undefined) return "—";
    if (fact.tools.length === 0) return "(none)";
    const shown = fact.tools.slice(0, TOOL_NAMES_SHOWN).join(", ");
    const extra = fact.tools.length - TOOL_NAMES_SHOWN;
    return extra > 0 ? `${shown} +${extra}` : shown;
  }

  private footer(): string {
    switch (this.mode) {
      case "installing":
        return this.fg("dim", "installing - esc cannot cancel");
      case "confirm":
        return this.fg("dim", "↑↓ choose · enter confirms · esc back");
      default:
        if (this.focus === "list") {
          return this.searchQuery !== ""
            ? this.fg("dim", "type to refine · backspace edits · esc clears search")
            : this.fg(
                "dim",
                "↑↓ move · type to search · enter installs or removes · tab opens the pane · esc close",
              );
        }
        return this.fg(
          "dim",
          "enter installs or removes · tab or left returns to the list · esc close",
        );
    }
  }
}

function requirementsText(requirements: readonly ExtensionRequirement[] | undefined): string {
  if (requirements === undefined) return "unknown - disclosed at install";
  if (requirements.length === 0) return "none declared";
  return requirements.map(({ kind, name }) => `${kind}: ${name}`).join(", ");
}

/** Viewport height of the board surface; unknown terminals fall back. */
function viewportRows(): number {
  const rows = process.stdout.rows;
  if (typeof rows === "number" && Number.isFinite(rows) && rows > 0)
    return Math.max(8, Math.floor(rows));
  return 40;
}
