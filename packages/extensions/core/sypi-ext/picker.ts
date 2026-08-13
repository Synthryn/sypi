/** Settings extensions board with grouped state, selected details, and inline install progress. */
import {
  type Component,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";

import { searchIndex } from "./catalog.ts";
import {
  authorText,
  batchInstallSourceForRow,
  comparePickerRows,
  HEADER_ROWS,
  INSTALL_TICK_MS,
  installSourceForRow,
  type InstallStage,
  isPresentRow,
  isSearchCharacter,
  licenseText,
  measureTokenFacts,
  pickerHeader,
  pickerViewportRows,
  presentGroup,
  requirementDisclosure,
  rowAction,
  SQ,
  toolWireTokens,
  trustDisclosure,
  trustLine,
  type ExtensionPickerOptions,
  type Fg,
  type PerformInstall,
  type PerformRemove,
  type PickerInstallResult,
  type PickerResult,
  type PickerRow,
  type TokenFact,
  type InstallTarget,
} from "./picker-support.ts";
import { renderPickerSurface } from "./picker-layout.ts";
import { buildInstallResult, renderPickerFooter, renderPickerPane } from "./picker-render.ts";
import { createPickerInputLayer } from "./picker-input.ts";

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
  type PickerInstallResult,
  type PickerResult,
  type PickerRow,
  type TokenFact,
};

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
  private readonly catalogNote: string | undefined;
  private readonly now: () => number;
  private mode: "browse" | "confirm" | "bulk-confirm" | "installing" | "result" = "browse";
  private confirmKind: "install" | "remove" = "install";
  private readonly debugInstallAll: boolean;
  private selectedName: string;
  private searchQuery = "";
  private detailFocused = false;
  private detailScrollTop = 0;
  private pointerSelectionReady = false;
  private confirmAction: 0 | 1 | 2 = 0;
  private installStage: InstallStage = "check";
  private installStartedAt = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private readonly selectedNames = new Set<string>();
  private installQueue: readonly InstallTarget[] = [];
  private installAllTargets: readonly InstallTarget[] = [];
  private installIndex = 0;
  private installResults: PickerInstallResult[] = [];

  readonly inputLayer = createPickerInputLayer((data) => this.handleInput(data));

  constructor(options: ExtensionPickerOptions) {
    this.rows = [...options.rows].toSorted(comparePickerRows);
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.requestRender = options.requestRender;
    this.done = options.done;
    this.performInstall = options.performInstall;
    this.performRemove = options.performRemove;
    this.catalogNote = options.catalogNote;
    this.debugInstallAll = options.debugInstallAll === true;
    this.now = options.now ?? Date.now;
    this.selectedName = "";
    this.rebuildList();
  }

  /** Rebuild the visible rows for the current search query, in stable group order. */
  private rebuildList(): void {
    const previousName = this.selectedName;
    const query = this.searchQuery.trim();
    const entries = searchIndex(
      { version: 2, extensions: this.rows.map((row) => row.entry) },
      query,
    );
    const matches = new Set(entries.map((entry) => entry.name));
    this.items = this.rows.filter((row) => matches.has(row.entry.name));
    const preservedIndex = this.items.findIndex((row) => row.entry.name === previousName);
    this.selected = preservedIndex >= 0 ? preservedIndex : 0;
    this.selectedName = this.items[this.selected]?.entry.name ?? "";
    this.detailScrollTop = 0;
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
    this.detailScrollTop = 0;
  }

  private selectItem(index: number): void {
    const clamped = Math.max(0, Math.min(index, this.items.length - 1));
    if (clamped === this.selected) return;
    this.selected = clamped;
    this.selectedName = this.items[clamped]?.entry.name ?? "";
    this.detailScrollTop = 0;
  }

  private activateSelected(): void {
    const row = this.items[this.selected];
    if (row !== undefined) this.beginAction(row);
  }

  private toggleSelected(): void {
    const row = this.items[this.selected];
    if (row === undefined || rowAction(row) !== "install") return;
    if (this.selectedNames.has(row.entry.name)) this.selectedNames.delete(row.entry.name);
    else this.selectedNames.add(row.entry.name);
    this.requestRender();
  }

  private beginBatchInstall(): void {
    const targets = this.rows
      .filter((row) => this.selectedNames.has(row.entry.name) && rowAction(row) === "install")
      .map((row) => ({
        row,
        source: batchInstallSourceForRow(row),
      }));
    if (targets.length === 0) return;
    this.selectedNames.clear();
    this.startInstallQueue(targets);
  }

  private beginInstallAll(): void {
    if (!this.debugInstallAll) return;
    const targets = this.rows
      .filter((row) => rowAction(row) === "install" && row.localSource !== undefined)
      .map((row) => {
        const source = batchInstallSourceForRow(row);
        return { row: source === row.source ? row : { ...row, source }, source };
      });
    if (targets.length === 0) return;
    this.installAllTargets = targets;
    this.confirmAction = 0;
    this.mode = "bulk-confirm";
    this.detailFocused = false;
    this.requestRender();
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
    this.detailFocused = false;
    this.confirmAction = 0;
  }
  private completeRemove(row: PickerRow): void {
    const result = this.performRemove(row);
    this.done({ source: row.source, message: result.message, ok: result.ok });
  }

  private startInstall(row: PickerRow, source: string): void {
    this.selectedNames.delete(row.entry.name);
    this.startInstallQueue([{ row: source === row.source ? row : { ...row, source }, source }]);
  }

  private startInstallQueue(targets: readonly InstallTarget[]): void {
    const first = targets[0];
    if (first === undefined) return;
    this.installQueue = targets;
    this.installAllTargets = [];
    this.installIndex = 0;
    this.installResults = [];
    this.selectedName = first.row.entry.name;
    const visibleIndex = this.items.findIndex((row) => row.entry.name === this.selectedName);
    if (visibleIndex >= 0) this.selected = visibleIndex;
    this.mode = "installing";
    this.installStage = "check";
    this.installStartedAt = this.now();
    this.ticker = setInterval(() => this.requestRender(), INSTALL_TICK_MS);
    this.ticker.unref?.();
    void this.runInstallQueue();
  }

  private async runInstallQueue(): Promise<void> {
    while (this.installIndex < this.installQueue.length) {
      const target = this.installQueue[this.installIndex];
      if (target === undefined) break;
      this.selectedName = target.row.entry.name;
      const visibleIndex = this.items.findIndex((row) => row.entry.name === this.selectedName);
      if (visibleIndex >= 0) this.selected = visibleIndex;
      this.installStage = "check";
      this.installStartedAt = this.now();
      this.requestRender();
      let result: { readonly message: string; readonly ok: boolean };
      try {
        const installRow =
          target.source === target.row.source
            ? target.row
            : { ...target.row, source: target.source };
        result = await this.performInstall(installRow, (stage) => {
          this.installStage = stage;
          this.requestRender();
        });
      } catch (error: unknown) {
        result = {
          message: `ext install failed for ${target.source}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          ok: false,
        };
      }
      this.installResults.push({
        name: target.row.entry.name,
        source: target.source,
        message: result.message,
        ok: result.ok,
      });
      this.installIndex += 1;
    }
    this.stopTicker();
    this.mode = "result";
    this.requestRender();
  }

  private showInstallResult(result: PickerInstallResult): void {
    this.stopTicker();
    this.installQueue = [];
    this.installIndex = 0;
    this.installResults = [result];
    this.mode = "result";
    this.requestRender();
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
      case "result":
        this.handleResultKey(key);
        return;
      case "confirm":
        this.handleConfirmKey(key);
        return;
      case "bulk-confirm":
        this.handleBulkConfirmKey(key);
        return;
      case "browse":
        this.handleBrowseKey(key);
        return;
    }
  }

  private handleResultKey(key: string): void {
    const kb = getKeybindings();
    if (kb.matches(key, "tui.select.confirm") || kb.matches(key, "tui.select.cancel")) {
      this.done(this.installResult());
    }
  }

  private handleConfirmKey(key: string): void {
    const kb = getKeybindings();
    if (key === "\t" || key === "\u001b[Z" || kb.matches(key, "tui.select.cancel")) {
      this.mode = "browse";
      return;
    }
    const optionCount = this.confirmKind === "install" ? 3 : 2;
    if (kb.matches(key, "tui.select.up") || kb.matches(key, "tui.select.down")) {
      const delta = kb.matches(key, "tui.select.up") ? -1 : 1;
      const next = (this.confirmAction + delta + optionCount) % optionCount;
      this.confirmAction = next as 0 | 1 | 2;
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      const row = this.selectedRow();
      if (row === undefined) return;
      if (this.confirmAction === (this.confirmKind === "install" ? 2 : 1)) {
        this.mode = "browse";
        this.requestRender();
        return;
      }
      if (this.confirmKind === "remove") this.completeRemove(row);
      else {
        const method = this.confirmAction === 1 ? "git" : "npm";
        const source = installSourceForRow(row, method);
        if (source === undefined) {
          this.showInstallResult({
            name: row.entry.name,
            source: row.source,
            message: `ext cannot install ${row.entry.name} - catalog has no ${method}: source`,
            ok: false,
          });
          return;
        }
        this.startInstall(row, source);
      }
    }
  }

  private handleBulkConfirmKey(key: string): void {
    const kb = getKeybindings();
    if (kb.matches(key, "tui.select.cancel")) {
      this.installAllTargets = [];
      this.mode = "browse";
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.up") || kb.matches(key, "tui.select.down")) {
      this.confirmAction = this.confirmAction === 0 ? 1 : 0;
      this.requestRender();
      return;
    }
    if (kb.matches(key, "tui.select.confirm")) {
      if (this.confirmAction === 1) {
        this.installAllTargets = [];
        this.mode = "browse";
        this.requestRender();
        return;
      }
      const targets = this.installAllTargets;
      this.startInstallQueue(targets);
    }
  }

  private handleBrowseKey(key: string): void {
    const kb = getKeybindings();
    if (key === "\t" || key === "\u001b[Z") {
      this.detailFocused = !this.detailFocused;
      this.requestRender();
      return;
    }
    if (this.detailFocused) {
      if (kb.matches(key, "tui.select.cancel")) {
        this.detailFocused = false;
        this.detailScrollTop = 0;
        this.requestRender();
        return;
      }
      if (kb.matches(key, "tui.select.up")) {
        this.detailScrollTop = Math.max(0, this.detailScrollTop - 1);
        this.requestRender();
        return;
      }
      if (kb.matches(key, "tui.select.down")) {
        this.detailScrollTop += 1;
        this.requestRender();
        return;
      }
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
    if (key === " ") {
      this.toggleSelected();
      return;
    }
    if (this.searchQuery === "" && key === "A") {
      this.beginInstallAll();
      return;
    }
    if (this.searchQuery === "" && (key === "i" || key === "I")) {
      this.beginBatchInstall();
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

  render(width: number, context?: RenderContext): string[] {
    const viewport = pickerViewportRows();
    const footer = renderPickerFooter({
      fg: this.fg,
      width,
      mode: this.mode,
      searchQuery: this.searchQuery,
      detailFocused: this.detailFocused,
      row: this.selectedRow(),
      selectedCount: this.selectedNames.size,
      debugInstallAll:
        this.debugInstallAll &&
        this.rows.some((row) => rowAction(row) === "install" && row.localSource !== undefined),
    });
    const header = pickerHeader(
      this.fg,
      this.searchQuery,
      this.selectedName,
      width,
      this.catalogNote,
    );
    return renderPickerSurface({
      width,
      viewport,
      headerRows: HEADER_ROWS,
      splitHeaderRows: header.length,
      header,
      footer,
      divider: SQ.h,
      fg: this.fg,
      context,
      browse: this.mode === "browse",
      renderList: (listWidth, budget, listContext) =>
        this.renderList(listWidth, budget, listContext),
      renderPane: (paneWidth, budget) => this.renderPane(paneWidth, budget),
    });
  }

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
    let maxItems = Math.max(1, budget - 1);
    let start = 0;
    for (;;) {
      start = Math.max(0, Math.min(this.selected - Math.floor(maxItems / 2), count - maxItems));
      const clipped = start > 0 || start + maxItems < count;
      if (this.estimateLines(start, maxItems) + (clipped ? 1 : 0) <= budget || maxItems === 1) {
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
      this.publishRowRegion(context, nameRow, index, 1, width);
    }
    if (start > 0 || start + maxItems < count) {
      if (remaining > 0) lines.push(this.fg("muted", `  (${this.selected + 1}/${count})`));
    }
    return lines;
  }

  /** Lines the window needs: one per item, plus visible group headers. */
  private estimateLines(start: number, count: number): number {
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
      lines += 1;
    }
    return lines;
  }

  /** One row's scan line: selection, title, and a right-aligned state. */
  private nameLine(row: PickerRow, index: number, width: number): string {
    const state = `[${presentGroup(row)}]`;
    const prefix = index === this.selected ? "→ " : "  ";
    const marker = this.selectedNames.has(row.entry.name) ? " *" : "";
    const nameWidth = Math.max(1, width - visibleWidth(prefix) - visibleWidth(state) - 1);
    const name = truncateToWidth(row.entry.name, Math.max(1, nameWidth - marker.length), "…");
    const gap = " ".repeat(
      Math.max(
        1,
        width - visibleWidth(prefix) - visibleWidth(name) - marker.length - visibleWidth(state),
      ),
    );
    const title = index === this.selected ? this.fg("accent", name) : this.fg("text", name);
    return `${this.fg(index === this.selected ? "accent" : "dim", prefix)}${title}${this.fg(
      this.selectedNames.has(row.entry.name) ? "success" : "dim",
      marker,
    )}${gap}${this.fg(isPresentRow(row) ? "success" : "muted", state)}`;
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
        if (!this.pointerSelectionReady || this.selected !== index) {
          this.selectItem(index);
          this.pointerSelectionReady = true;
          this.requestRender();
          return;
        }
        this.pointerSelectionReady = false;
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

  private renderPane(width: number, budget: number): string[] {
    const state = {
      detailFocused: this.detailFocused,
      detailScrollTop: this.detailScrollTop,
    };
    const lines = renderPickerPane({
      mode: this.mode,
      row: this.selectedRow(),
      width,
      budget,
      fg: this.fg,
      tokenFacts: this.tokenFacts,
      detailState: state,
      confirmKind: this.confirmKind,
      confirmAction: this.confirmAction,
      installStage: this.installStage,
      elapsedMs: this.now() - this.installStartedAt,
      installQueueLength: this.installQueue.length,
      installIndex: this.installIndex,
      installResults: this.installResults,
      installAllCount: this.installAllTargets.length,
    });
    this.detailScrollTop = state.detailScrollTop;
    return lines;
  }

  private installResult(): PickerResult | undefined {
    return buildInstallResult(this.installResults);
  }
}
