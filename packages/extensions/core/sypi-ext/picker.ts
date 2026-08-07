/**
 * sypi-ext/picker — the /extensions board content.
 *
 * A fullscreen scan board: rows grouped by install state under a visible
 * header — installed first, core rows before optional, then alphabetical —
 * and each row's name over its summary wrapped at the surface's full width.
 * The description is the payload, so it renders at full strength across the
 * terminal's width rather than a centered card's capped column; the install
 * state is metadata the group header carries. A details pane below the list
 * shows the selected row's facts, and install confirmation lives inside the
 * board: enter on a row switches the pane to an inline confirm step
 * (requirement disclosure and integrity stay visible), and accepting runs
 * the install with a staged progress bar in the pane.
 */
import { fillMeter, keyValue, span } from "@synthryn/sypi-coding-agent/extension-api";
import type { Component, PointerIntent, RenderContext, TuiInputLayer } from "@synthryn/sypi-tui";
import { getKeybindings, truncateToWidth } from "@synthryn/sypi-tui"; // oxlint-disable-line eslint/no-duplicate-imports, import/no-duplicates -- merge exceeds the oversize ceiling

import { searchIndex } from "./catalog.ts";
import {
  authorText,
  comparePickerRows,
  costNote,
  costText,
  descriptionLines,
  HEADER_ROWS,
  INSTALL_TICK_MS,
  installStatusLine,
  type InstallStage,
  isPresentRow,
  isSearchCharacter,
  keyHint,
  legendSegments,
  licenseText,
  pickerActionLine,
  pickerHeader,
  pickerViewportRows,
  presentGroup,
  removalDisclosure,
  requirementDisclosure,
  requirementsText,
  rowAction,
  SQ,
  toolsText,
  trustDisclosure,
  trustLine,
  type ExtensionPickerOptions,
  type Fg,
  type PerformInstall,
  type PerformRemove,
  type PickerResult,
  type PickerRow,
  type TokenFact,
  wrapLegend,
} from "./picker-support.ts";

export {
  authorText,
  licenseText,
  measureTokenFacts,
  requirementDisclosure,
  toolWireTokens,
  trustDisclosure,
  trustLine,
  type ExtensionPickerOptions,
  type Fg,
  type InstallStage,
  type PerformInstall,
  type PerformRemove,
  type PickerResult,
  type PickerRow,
  type TokenFact,
} from "./picker-support.ts";

/** Browse/confirm/install state machine; esc walks back a step at a time. */
export class ExtensionPicker implements Component {
  /** All rows in stable scan order; `items` is the search-filtered view. */
  private readonly rows: readonly PickerRow[];
  private items: PickerRow[] = [];
  private selected = 0;
  private readonly tokenFacts: ReadonlyMap<string, TokenFact>;
  private readonly fg: Fg;
  private readonly requestRender: () => void;
  private readonly done: (result: PickerResult | undefined) => void;
  private readonly performInstall: PerformInstall;
  private readonly performRemove: PerformRemove;
  private readonly now: () => number;
  private mode: "browse" | "confirm" | "installing" = "browse";
  private confirmKind: "install" | "remove" = "install";
  private selectedName: string;
  private searchQuery = "";
  private confirmAction: 0 | 1 = 0;
  private installStage: InstallStage = "check";
  private installStartedAt = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;

  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") this.handleInput(event.data);
    },
  };

  constructor(options: ExtensionPickerOptions) {
    this.rows = [...options.rows].toSorted(comparePickerRows);
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.requestRender = options.requestRender;
    this.done = options.done;
    this.performInstall = options.performInstall;
    this.performRemove = options.performRemove;
    this.now = options.now ?? Date.now;
    this.selectedName = "";
    this.rebuildList();
  }

  /** Rebuild the visible rows for the current search query, in stable group order. */
  private rebuildList(): void {
    const query = this.searchQuery.trim();
    const entries = searchIndex(
      { version: 2, extensions: this.rows.map((row) => row.entry) },
      query,
    );
    const matches = new Set(entries.map((entry) => entry.name));
    this.items = this.rows.filter((row) => matches.has(row.entry.name));
    this.selected = 0;
    this.selectedName = this.items[0]?.entry.name ?? "";
  }

  private selectedRow(): PickerRow | undefined {
    return this.rows.find((row) => row.entry.name === this.selectedName);
  }

  /** Move the cursor one row, wrapping at the ends like the rest of the surface. */
  private moveSelection(delta: -1 | 1): void {
    if (this.items.length === 0) return;
    const last = this.items.length - 1;
    const next = this.selected + delta;
    this.selected = next < 0 ? last : next > last ? 0 : next;
    this.selectedName = this.items[this.selected]?.entry.name ?? "";
  }

  private selectItem(index: number): void {
    const clamped = Math.max(0, Math.min(index, this.items.length - 1));
    if (clamped === this.selected) return;
    this.selected = clamped;
    this.selectedName = this.items[clamped]?.entry.name ?? "";
  }

  private activateSelected(): void {
    const row = this.items[this.selected];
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
        return;
      }
      if (this.confirmKind === "remove") this.completeRemove(row);
      else void this.startInstall(row);
    }
  }

  private handleBrowseKey(key: string): void {
    const kb = getKeybindings();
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
    if (isSearchCharacter(key)) {
      this.searchQuery += key;
      this.rebuildList();
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.up")) {
      this.moveSelection(-1);
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.down")) {
      this.moveSelection(1);
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) this.activateSelected();
  }

  invalidate(): void {}

  dispose(): void {
    this.stopTicker();
  }

  /**
   * The whole-terminal layout: headline, scan list, divider, details pane,
   * legend. The list and pane share the viewport, so a tall pane shrinks the
   * list rather than pushing chrome past the last row.
   */
  render(width: number, context?: RenderContext): string[] {
    const viewport = pickerViewportRows();
    const footer = this.footer(width);
    const pane = this.renderPane(width);
    const chrome = HEADER_ROWS + 3 + footer.length; // header, divider, its blank, footer's blank
    const paneShown = pane.slice(0, Math.max(0, viewport - chrome - 2));
    const listBudget = Math.max(2, viewport - chrome - paneShown.length);
    const list = this.renderList(
      width,
      listBudget,
      this.mode === "browse" ? context?.offset(HEADER_ROWS) : undefined,
    );
    return [
      ...pickerHeader(this.fg, this.searchQuery, this.selectedName, width),
      ...list,
      this.fg("dim", SQ.h.repeat(width)),
      "",
      ...paneShown,
      "",
      ...footer,
    ];
  }

  /**
   * The scan list: group headers and rows (name over its wrapped summary),
   * windowed to `budget` lines with the selection kept in view, plus a
   * scroll indicator when the window clips. Rows publish pointer regions
   * while browsing, covering the name and summary lines.
   */
  private renderList(width: number, budget: number, context?: RenderContext): string[] {
    const count = this.items.length;
    if (count === 0) {
      return [
        this.fg(
          "muted",
          truncateToWidth(`no extensions match ${this.searchQuery.trim()}`, width, "…"),
        ),
        this.fg("muted", "esc clears"),
      ];
    }
    let maxItems = Math.max(1, Math.floor(budget / 2));
    let start = 0;
    for (;;) {
      start = Math.max(0, Math.min(this.selected - Math.floor(maxItems / 2), count - maxItems));
      const clipped = start > 0 || start + maxItems < count;
      if (
        this.estimateLines(start, maxItems, width) + (clipped ? 1 : 0) <= budget ||
        maxItems === 1
      ) {
        break;
      }
      maxItems -= 1;
    }
    const lines: string[] = [];
    let remaining = budget;
    for (let index = start; index < start + maxItems && remaining > 0; index += 1) {
      const row = this.items[index];
      if (row === undefined) continue;
      const previous = index > start ? this.items[index - 1] : undefined;
      if (
        index === start ||
        previous === undefined ||
        presentGroup(previous) !== presentGroup(row)
      ) {
        lines.push(this.fg("muted", `  ${presentGroup(row)}`));
        remaining -= 1;
      }
      lines.push(this.nameLine(row, index, width));
      remaining -= 1;
      const nameRow = lines.length - 1;
      const shown = descriptionLines(row, width).slice(0, Math.max(0, remaining));
      lines.push(...shown.map((line) => this.fg("text", line)));
      remaining -= shown.length;
      this.publishRowRegion(context, nameRow, index, 1 + shown.length, width);
    }
    if (start > 0 || start + maxItems < count) {
      if (remaining > 0) lines.push(this.fg("muted", `  (${this.selected + 1}/${count})`));
    }
    return lines;
  }

  /** Lines the window needs: group headers, names, and wrapped summaries. */
  private estimateLines(start: number, count: number, width: number): number {
    let lines = 0;
    for (let index = start; index < start + count; index += 1) {
      const row = this.items[index];
      if (row === undefined) continue;
      const previous = index > start ? this.items[index - 1] : undefined;
      if (
        index === start ||
        previous === undefined ||
        presentGroup(previous) !== presentGroup(row)
      ) {
        lines += 1;
      }
      lines += 1 + descriptionLines(row, width).length;
    }
    return lines;
  }

  /** One row's name line: the selection pointer, then the name elided at the surface. */
  private nameLine(row: PickerRow, index: number, width: number): string {
    const name = truncateToWidth(row.entry.name, Math.max(1, width - 2), "…");
    return index === this.selected ? this.fg("accent", `→ ${name}`) : this.fg("text", `  ${name}`);
  }

  private publishRowRegion(
    context: RenderContext | undefined,
    row: number,
    index: number,
    height: number,
    width: number,
  ): void {
    if (context === undefined) return;
    context.publish({
      id: `select-item-${index}`,
      column: 0,
      row,
      width: Math.max(1, width),
      height,
      handlePointer: (intent) => this.handlePointerIntent(index, intent),
    });
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.selectItem(index);
        this.requestRender();
        return;
      case "activate":
        this.selectItem(index);
        this.activateSelected();
        return;
      case "dismiss":
        this.done(undefined);
        return;
      case "scroll":
        this.moveSelection(intent.delta);
        this.requestRender();
        return;
    }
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
    const author = authorText(row.entry);
    const license = licenseText(row.entry);
    const fields: Array<{ readonly label: string; readonly value: string }> = [
      { label: "status", value: isPresentRow(row) ? "installed" : "available" },
      { label: "core", value: row.entry.core === true ? "core - ships in product" : "optional" },
      { label: "source", value: row.source },
      ...(row.entry.category === undefined
        ? []
        : [{ label: "category", value: row.entry.category }]),
      { label: "context cost", value: costText(fact, row.entry) },
      ...(row.entry.extensionApi === ""
        ? []
        : [{ label: "extension api", value: row.entry.extensionApi }]),
      { label: "tools", value: toolsText(fact) },
      { label: "requirements", value: requirementsText(row.entry.requirements) },
      ...(author === undefined ? [] : [{ label: "author", value: author }]),
      ...(license === undefined ? [] : [{ label: "license", value: license }]),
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
    lines.push(this.fg("dim", trustLine(row.entry)));
    lines.push(this.fg("dim", costNote(fact, row.entry)));
    lines.push("");
    lines.push(pickerActionLine(this.fg, row));
    return lines;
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
    const author = authorText(row.entry);
    const license = licenseText(row.entry);
    const lines = [this.fg("accent", truncateToWidth(`install ${row.entry.name}`, width, ""))];
    lines.push("");
    lines.push(this.fg("dim", trustDisclosure(row.entry)));
    lines.push(
      ...keyValue(
        [
          ...(author === undefined
            ? []
            : [{ label: span("dim", "author"), value: span("dim", author) }]),
          ...(license === undefined
            ? []
            : [{ label: span("dim", "license"), value: span("dim", license) }]),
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
   * through so a rebound key updates its own advertisement, and wrapped to
   * the surface rather than truncated — the frame's own hint is suppressed
   * at the mount, so this line is what teaches the keys. Bare `q` is the
   * picker's hardcoded extra and is advertised as such.
   */
  private footer(width: number): string[] {
    const kb = getKeybindings();
    const up = keyHint(kb.getKeys("tui.select.up"), "↑");
    const down = keyHint(kb.getKeys("tui.select.down"), "↓");
    const row = this.selectedRow();
    const segments = legendSegments(
      {
        mode: this.mode,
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
