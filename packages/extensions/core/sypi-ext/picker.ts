/**
 * sypi-ext/picker — the /extensions board content.
 *
 * A two-pane picker in the settings-selector wide layout: the extension list
 * in the sidebar and a description pane for the selected entry on the right
 * (divider between, focused pane accented while the receded pane faints);
 * narrow terminals stack the list over the pane instead. The pane shows the
 * model-context token delta each extension costs, measured from the live
 * tool registry for installed extensions (see {@link measureTokenFacts}); a
 * catalog entry without installed code shows "—" rather than an invented
 * number. Install confirmation lives inside the picker: Enter on an
 * available row switches the pane to an inline confirm step (requirement
 * disclosure and integrity stay visible), and accepting runs the install
 * with a staged progress bar in the pane.
 */
import {
  fillMeter,
  getSelectListTheme,
  keyValue,
  span,
} from "@synthryn/sypi-coding-agent/extension-api";
import type {
  Component,
  RenderContext,
  SelectItem,
  TuiInputEvent,
  TuiInputLayer,
} from "@synthryn/sypi-tui";
import { getKeybindings, SelectList, truncateToWidth } from "@synthryn/sypi-tui";
import { searchIndex } from "./catalog.ts";
import {
  BOARD_LAYOUT,
  BOARD_MAX_VISIBLE,
  clipRows,
  costNote,
  costText,
  HEADER_ROWS,
  INSTALL_TICK_MS,
  installStatusLine,
  type InstallStage,
  isPresentRow,
  keyHint,
  legendSegments,
  padTo,
  removalDisclosure,
  requirementDisclosure,
  requirementsText,
  rowAction,
  SIDEBAR_FRACTION,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SQ,
  toolsText,
  type Fg,
  type PickerRow,
  type TokenFact,
  boardBodyRows,
  WIDE_MIN_COLUMNS,
  wrapLegend,
} from "./picker-support.ts";

export {
  measureTokenFacts,
  requirementDisclosure,
  toolWireTokens,
  type Fg,
  type InstallStage,
  type PickerRow,
  type TokenFact,
} from "./picker-support.ts";

/** The result the board resolves with; undefined means dismissed. */
export interface PickerResult {
  readonly source: string;
  readonly message: string;
  readonly ok: boolean;
}

/** Install runs with staged progress reported through this seam. */
export type PerformInstall = (
  row: PickerRow,
  onStage: (stage: InstallStage) => void,
) => Promise<{ readonly message: string; readonly ok: boolean }>;

/** Removal is synchronous; the message becomes the board's receipt. */
export type PerformRemove = (row: PickerRow) => { readonly message: string; readonly ok: boolean };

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

/** Browse/confirm/install state machine; esc walks back a step at a time. */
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
  private confirmKind: "install" | "remove" = "install";
  private focus: "list" | "pane" = "list";
  private selectedName: string;
  private searchQuery = "";
  private confirmAction: 0 | 1 = 0;
  private installStage: InstallStage = "check";
  private installStartedAt = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;

  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleLayerInput(event),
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
    };
    this.list.onSelect = (item) => this.activateRow(item.value);
    this.list.onCancel = (): void => this.done(undefined);
  }

  /** Rebuild the sidebar items from the rows the current search query leaves. */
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
        label: `${isPresentRow(row) ? "installed" : "available"}  ${row.entry.name}`,
        description: row.entry.summary,
      }));
    this.list = new SelectList(this.items, BOARD_MAX_VISIBLE, getSelectListTheme(), BOARD_LAYOUT);
    this.attachListHandlers();
    this.selectedName = this.items[0]?.value ?? "";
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
    if (row !== undefined) this.beginAction(row);
  }

  /**
   * Open the confirm step for whichever way this row goes. Removal confirms
   * on the same surface as installation: one enter is not a mandate to drop
   * an extension the user still relies on. A core row acts on nothing.
   */
  private beginAction(row: PickerRow): void {
    const action = rowAction(row);
    if (action === "none") return;
    this.confirmKind = action;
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
    // Bare "q" closes the board from an empty search; with a search active it
    // is an ordinary search character.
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
      if (this.confirmAction !== 0) {
        this.mode = "browse";
        this.focus = "list";
        return;
      }
      if (this.confirmKind === "remove") this.completeRemove(row);
      else void this.startInstall(row);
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
      if (row !== undefined) this.beginAction(row);
    }
  }

  /** A printable character appends to the search; control sequences pass on. */
  private isSearchCharacter(key: string): boolean {
    if (key.length !== 1) return false;
    const code = key.charCodeAt(0);
    return code > 31 && code !== 127;
  }

  invalidate(): void {
    this.list.invalidate();
  }

  dispose(): void {
    this.stopTicker();
  }

  render(width: number, context?: RenderContext): string[] {
    return width < WIDE_MIN_COLUMNS
      ? this.renderNarrow(width, context)
      : this.renderWide(width, context);
  }

  /**
   * The sidebar list, or the picker-owned empty state when a search leaves
   * nothing. The context reaches the list only while browsing, so its rows
   * publish pointer regions exactly when a click on them is meaningful.
   */
  private renderList(width: number, context?: RenderContext): string[] {
    if (this.items.length === 0) {
      return [
        this.fg(
          "dim",
          truncateToWidth(`no extensions match ${this.searchQuery.trim()}`, width, "…"),
        ),
        this.fg("dim", "esc clears"),
      ];
    }
    return this.list.render(width, this.mode === "browse" ? context : undefined);
  }

  private renderWide(width: number, context?: RenderContext): string[] {
    const sidebarWidth = Math.min(
      SIDEBAR_MAX,
      Math.max(SIDEBAR_MIN, Math.floor(width * SIDEBAR_FRACTION)),
    );
    const contentWidth = Math.max(16, width - sidebarWidth - 3);
    const inList = this.focus === "list";
    const header = [this.paneLabelsRow(sidebarWidth, contentWidth, inList), ""];
    const footer = this.footer(width);
    const bodyRows = Math.max(1, boardBodyRows() - header.length - 1 - footer.length);
    const listLines = this.renderList(sidebarWidth, context?.offset(HEADER_ROWS));
    const paneLines = this.renderPane(contentWidth);
    // The gutter thickens against whichever pane is focused: a colour swap
    // alone leans on SGR faint (`faintPaneLine`), which some terminals render
    // identically to normal text, leaving tab with no visible effect.
    const bar = this.fg("borderAccent", SQ.v);
    const gutter = inList ? `${bar}${SQ.v} ` : ` ${SQ.v}${bar}`;
    const body: string[] = [];
    for (let index = 0; index < bodyRows; index += 1) {
      const left = inList ? (listLines[index] ?? "") : this.faintPaneLine(listLines[index] ?? "");
      const right = inList ? this.faintPaneLine(paneLines[index] ?? "") : (paneLines[index] ?? "");
      body.push(`${padTo(left, sidebarWidth)}${gutter}${right}`);
    }
    return [...header, ...body, "", ...footer];
  }

  private renderNarrow(width: number, context?: RenderContext): string[] {
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const header = [this.fg("accent", truncateToWidth(`extensions · ${headline}`, width, "")), ""];
    const footer = this.footer(width);
    const bodyRows = Math.max(1, boardBodyRows() - header.length - 1 - footer.length);
    const paneLines = this.renderPane(width);
    const listRows = Math.max(3, bodyRows - paneLines.length - 1);
    // The stacked layout slices the list, so rows the pane covers must not
    // keep pointer regions.
    const listLines = this.renderList(
      width,
      context === undefined ? undefined : clipRows(context.offset(HEADER_ROWS), listRows),
    );
    const shownList = listLines.slice(0, listRows);
    const body = [...shownList];
    if (paneLines.length > 0) {
      body.push(this.fg("dim", SQ.h.repeat(width)));
      body.push(...paneLines.slice(0, Math.max(0, bodyRows - shownList.length - 1)));
    }
    return [...header, ...body, "", ...footer];
  }

  /** Pane anchor row: names each half of the split, focused side accented. */
  private paneLabelsRow(sidebarWidth: number, contentWidth: number, inList: boolean): string {
    const left = inList ? this.fg("accent", "extensions") : this.fg("dim", "extensions");
    const headline = this.searchQuery === "" ? this.selectedName : `search: ${this.searchQuery}`;
    const right = inList
      ? this.fg("dim", truncateToWidth(headline, contentWidth, ""))
      : this.fg("accent", truncateToWidth(headline, contentWidth, ""));
    return `${padTo(left, sidebarWidth)} ${SQ.v} ${right}`;
  }

  /** Recede one pane line with SGR faint, re-arming after inner colour resets. */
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
    const fields: Array<{ readonly label: string; readonly value: string }> = [
      { label: "status", value: isPresentRow(row) ? "installed" : "available" },
      { label: "core", value: row.entry.core === true ? "core - ships in product" : "optional" },
      { label: "source", value: row.source },
      { label: "summary", value: row.entry.summary },
      ...(row.entry.category === undefined
        ? []
        : [{ label: "category", value: row.entry.category }]),
      { label: "context cost", value: costText(fact, row.entry) },
      { label: "extension api", value: row.entry.extensionApi },
      { label: "tools", value: toolsText(fact) },
      { label: "requirements", value: requirementsText(row.entry.requirements) },
      ...(row.entry.homepage === undefined
        ? []
        : [{ label: "homepage", value: row.entry.homepage }]),
      ...(row.entry.docs === undefined ? [] : [{ label: "docs", value: row.entry.docs }]),
    ];
    const lines = [
      this.fg(
        "accent",
        truncateToWidth(`${row.entry.core === true ? "core " : ""}${row.entry.name}`, width, ""),
      ),
    ];
    lines.push(
      ...keyValue(
        fields.map(({ label, value }) => ({
          label: span("dim", label),
          value: span("dim", value),
        })),
        this.fg,
        { gap: 2 },
      )(width),
    );
    lines.push(this.fg("dim", costNote(fact, row.entry)));
    lines.push("");
    lines.push(this.actionLine(row));
    return lines;
  }

  /** The pane's action row: the affordance, or why a shipped row has none. */
  private actionLine(row: PickerRow): string {
    const action = rowAction(row);
    if (action === "none") return this.fg("dim", "  ships in product - nothing to install");
    return this.focus === "pane" ? this.fg("accent", `› ${action}`) : this.fg("dim", `  ${action}`);
  }

  private renderConfirm(row: PickerRow, width: number): string[] {
    return this.confirmKind === "remove"
      ? this.renderRemoveConfirm(row, width)
      : this.renderInstallConfirm(row, width);
  }

  private renderRemoveConfirm(row: PickerRow, width: number): string[] {
    return [
      this.fg("accent", truncateToWidth(`remove ${row.entry.name}`, width, "")),
      "",
      ...keyValue(
        [{ label: span("dim", "removes"), value: span("dim", removalDisclosure(row.source)) }],
        this.fg,
        { gap: 2 },
      )(width),
      "",
      this.confirmLine("remove now", 0),
      this.confirmLine("cancel", 1),
    ];
  }

  private renderInstallConfirm(row: PickerRow, width: number): string[] {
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
    const status = installStatusLine(
      this.installStage,
      this.now() - this.installStartedAt,
      width,
      fillMeter,
    );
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

  /**
   * The board's only legend, derived from the binding table the input goes
   * through so a rebound key updates its own advertisement, and wrapped to the
   * surface rather than truncated — the frame's own hint is suppressed at the
   * mount, so this line is what teaches the keys. Bare `q` and tab are the
   * picker's hardcoded extras and are advertised as such.
   */
  private footer(width: number): string[] {
    const kb = getKeybindings();
    const up = keyHint(kb.getKeys("tui.select.up"), "↑");
    const down = keyHint(kb.getKeys("tui.select.down"), "↓");
    const row = this.selectedRow();
    const segments = legendSegments(
      {
        mode: this.mode,
        focus: this.focus,
        searching: this.searchQuery !== "",
        action: row === undefined ? "none" : rowAction(row),
      },
      {
        move: `${up}${down}` === "↑↓" ? "↑↓" : `${up}/${down}`,
        confirm: keyHint(kb.getKeys("tui.select.confirm"), "enter"),
        cancel: keyHint(kb.getKeys("tui.select.cancel"), "esc"),
      },
    );
    return wrapLegend(segments, width).map((line) => this.fg("dim", line));
  }
}
