/** Settings extensions board with shared search, inspector, actions, and async states. */
import { type Component, type PickerSelection } from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings, type RenderContext, wrapTextWithAnsi } from "@synthryn/sypi-tui";

import { PickerSurface } from "./picker-layout.ts";
import {
  authorText,
  batchInstallSourceForRow,
  comparePickerRows,
  type ConfirmAction,
  INSTALL_TICK_MS,
  installSourceForRow,
  type InstallStage,
  licenseText,
  measureTokenFacts,
  pickerHeader,
  pickerItemMatchesQuery,
  pickerItems,
  pickerViewportRows,
  requirementDisclosure,
  rowAction,
  toolWireTokens,
  trustDisclosure,
  trustLine,
  type ExtensionPickerOptions,
  type Fg,
  type InstallTarget,
  type LoadPickerCatalog,
  type PerformInstall,
  type PerformRemove,
  type PickerCatalogSnapshot,
  type PickerInstallResult,
  type PickerResult,
  type PickerRow,
  type TokenFact,
} from "./picker-support.ts";
import { buildInstallResult, renderPickerFooter, renderPickerPane } from "./picker-render.ts";
import {
  type BrowseAction,
  type BrowseActionState,
  createBrowseActionBar,
  createBulkConfirmActionBar,
  createInstallConfirmActionBar,
  createPickerCancelClaim,
  createPickerInputLayer,
  createRemoveConfirmActionBar,
  createResultActionBar,
  isBrowseActionKey,
} from "./picker-input.ts";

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
  type LoadPickerCatalog,
  type PerformInstall,
  type PerformRemove,
  type PickerCatalogSnapshot,
  type PickerInstallResult,
  type PickerResult,
  type PickerRow,
  type TokenFact,
};

type PickerMode = "browse" | "confirm" | "bulk-confirm" | "installing" | "result";
export class ExtensionPicker implements Component {
  private rows: readonly PickerRow[];
  private tokenFacts: ReadonlyMap<string, TokenFact>;
  private readonly fg: Fg;
  private readonly bold: (text: string) => string;
  private readonly requestRender: () => void;
  private readonly done: (result: PickerResult | undefined) => void;
  private readonly performInstall: PerformInstall;
  private readonly performRemove: PerformRemove;
  private readonly loadCatalog: LoadPickerCatalog | undefined;
  private catalogNote: string | undefined;
  private readonly now: () => number;
  private mode: PickerMode = "browse";
  private confirmKind: "install" | "remove" = "install";
  private debugInstallAll: boolean;
  private selectedName: string;
  private readonly selectedNames = new Set<string>();
  private installStage: InstallStage = "check";
  private installStartedAt = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private installQueue: readonly InstallTarget[] = [];
  private installAllTargets: readonly InstallTarget[] = [];
  private installIndex = 0;
  private installResults: PickerInstallResult[] = [];
  private viewportRows: number | undefined;
  private readonly browseActions: ReturnType<typeof createBrowseActionBar>;
  private confirmActions: ReturnType<typeof createInstallConfirmActionBar> | undefined;
  private bulkConfirmActions: ReturnType<typeof createBulkConfirmActionBar> | undefined;
  private resultActions: ReturnType<typeof createResultActionBar> | undefined;
  private readonly surface: PickerSurface<string>;

  readonly inputLayer = createPickerInputLayer((data) => this.handleInput(data));
  readonly cancelClaim = createPickerCancelClaim(
    () => this.mode === "confirm" || this.mode === "bulk-confirm" || this.mode === "result",
    (data) => this.handleInput(data),
  );

  constructor(options: ExtensionPickerOptions) {
    this.rows = [...options.rows].toSorted(comparePickerRows);
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.bold = options.bold ?? ((text): string => text);
    this.requestRender = options.requestRender;
    this.done = options.done;
    this.performInstall = options.performInstall;
    this.performRemove = options.performRemove;
    this.loadCatalog = options.loadCatalog;
    this.catalogNote = options.catalogNote;
    this.debugInstallAll = options.debugInstallAll === true;
    this.now = options.now ?? Date.now;
    this.selectedName = this.rows[0]?.entry.name ?? "";
    this.browseActions = createBrowseActionBar({
      getState: () => this.browseState(),
      includeRefresh: this.loadCatalog !== undefined,
      includeInstallAll: this.debugInstallAll || this.loadCatalog !== undefined,
      theme: this.actionTheme(),
      onAction: (action) => this.handleBrowseAction(action),
      onCancel: () => this.done(undefined),
    });
    this.surface = new PickerSurface<string>({
      items: pickerItems(this.rows, this.selectedNames),
      loadItems: (signal) => this.loadPickerItems(signal),
      matchesQuery: (item, query) => pickerItemMatchesQuery(this.rows, item, query),
      theme: { fg: this.fg, bg: (_color, text) => text, bold: this.bold },
      requestRender: this.requestRender,
      onSelect: (selection) => this.selectRow(selection, true),
      onSelectionChange: (selection) => this.selectRow(selection, false),
      onCancel: () => this.cancelBrowse(),
      renderDetail: (selection, context) =>
        this.renderPane(selection.value, context.columns, context.focused),
      header: (width) =>
        pickerHeader(this.fg, this.surface.query, this.selectedName, width, this.catalogNote),
      footer: (width, context) => this.renderFooter(width, context),
      promptVisible: () => this.mode === "browse",
      promptPlaceholder: "search extensions",
      emptyState: "no installable extensions",
      noMatches: "no extensions match",
      detailEmptyState: "no extension details",
      detailOverflowHint: "↓ more details · tab to inspect",
      viewportRows: () => this.viewportRows ?? pickerViewportRows(),
    });
  }

  handleInput(data: string): void {
    switch (this.mode) {
      case "installing":
        return;
      case "result":
        this.resultActions?.handleInput(data);
        return;
      case "confirm":
        this.handleConfirmInput(data);
        return;
      case "bulk-confirm":
        this.handleBulkConfirmInput(data);
        return;
      case "browse":
        this.handleBrowseInput(data);
        return;
    }
  }

  invalidate(): void {
    this.surface.invalidate();
  }

  dispose(): void {
    this.stopTicker();
    this.browseActions.dispose();
    this.confirmActions?.dispose();
    this.bulkConfirmActions?.dispose();
    this.resultActions?.dispose();
    this.surface.dispose();
  }

  setViewportRows(rows: number): void {
    this.viewportRows = Math.max(1, Math.floor(rows));
  }

  render(width: number, context?: RenderContext): string[] {
    return this.surface.render(width, context);
  }

  private selectedRow(): PickerRow | undefined {
    return this.rows.find((row) => row.entry.name === this.selectedName);
  }

  private selectRow(selection: PickerSelection<string> | undefined, activate: boolean): void {
    this.selectedName = selection?.value ?? "";
    if (activate && selection !== undefined) {
      const row = this.selectedRow();
      if (row !== undefined) this.beginAction(row);
    }
    this.requestRender();
  }

  private handleBrowseInput(key: string): void {
    const keybindings = getKeybindings();
    if (key === "\t" || key === "\u001b[Z") {
      if (key === "\t") this.surface.focusNext();
      else this.surface.focusPrevious();
      this.requestRender();
      return;
    }

    const cancel =
      keybindings.matches(key, "tui.select.cancel") || (key === "q" && this.surface.query === "");
    if (cancel) {
      if (this.surface.activePaneIndex === 1) {
        this.surface.setActivePane(0);
        this.requestRender();
      } else {
        this.cancelBrowse();
      }
      return;
    }

    if (isBrowseActionKey(key) && this.surface.query === "") {
      const signal = this.browseActions.handleInput(key);
      if (signal !== "ignored") this.requestRender();
      return;
    }

    if (
      keybindings.matches(key, "tui.select.up") ||
      keybindings.matches(key, "tui.select.down") ||
      keybindings.matches(key, "tui.select.pageUp") ||
      keybindings.matches(key, "tui.select.pageDown") ||
      keybindings.matches(key, "tui.select.confirm") ||
      key === "\n"
    ) {
      this.surface.handlePaneInput(key);
      return;
    }

    this.surface.handleSearchInput(key);
  }

  private cancelBrowse(): void {
    if (this.surface.query !== "") {
      this.surface.setQuery("");
      this.requestRender();
      return;
    }
    this.done(undefined);
  }

  private beginAction(row: PickerRow): void {
    const action = rowAction(row);
    if (action === "none") return;
    this.confirmKind = action;
    this.mode = "confirm";
    this.surface.setActivePane(1);
    this.confirmActions?.dispose();
    this.confirmActions =
      action === "install"
        ? createInstallConfirmActionBar({
            getState: () => ({ row: this.selectedRow() }),
            theme: this.actionTheme(),
            onAction: (choice) => this.handleInstallConfirmAction(choice),
            onCancel: () => this.leaveConfirm(),
            onFocusChange: () => this.refreshSurface(),
          })
        : createRemoveConfirmActionBar({
            getState: () => ({ row: this.selectedRow() }),
            theme: this.actionTheme(),
            onAction: (choice) => this.handleRemoveConfirmAction(choice),
            onCancel: () => this.leaveConfirm(),
            onFocusChange: () => this.refreshSurface(),
          });
    this.refreshSurface();
  }

  private handleConfirmInput(key: string): void {
    if (key === "\t" || key === "\u001b[Z") {
      this.leaveConfirm();
      return;
    }
    this.confirmActions?.handleInput(key);
    this.refreshSurface();
  }

  private handleBulkConfirmInput(key: string): void {
    this.bulkConfirmActions?.handleInput(key);
    this.refreshSurface();
  }

  private leaveConfirm(): void {
    this.mode = "browse";
    this.installAllTargets = [];
    this.surface.setActivePane(0);
    this.refreshSurface();
  }

  private toggleSelected(): void {
    const row = this.selectedRow();
    if (row === undefined || rowAction(row) !== "install") return;
    if (this.selectedNames.has(row.entry.name)) this.selectedNames.delete(row.entry.name);
    else this.selectedNames.add(row.entry.name);
    this.surface.updateItems(() => pickerItems(this.rows, this.selectedNames));
    this.refreshSurface();
  }

  private beginBatchInstall(): void {
    const targets = this.rows
      .filter((row) => this.selectedNames.has(row.entry.name) && rowAction(row) === "install")
      .map((row) => ({ row, source: batchInstallSourceForRow(row) }));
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
    this.mode = "bulk-confirm";
    this.surface.setActivePane(1);
    this.bulkConfirmActions?.dispose();
    this.bulkConfirmActions = createBulkConfirmActionBar({
      getState: () => ({ row: this.selectedRow() }),
      theme: this.actionTheme(),
      onAction: (choice) => {
        if (choice === 1) this.leaveConfirm();
        else this.startInstallQueue(this.installAllTargets);
      },
      onCancel: () => this.leaveConfirm(),
      onFocusChange: () => this.refreshSurface(),
    });
    this.refreshSurface();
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
    this.mode = "installing";
    this.installStage = "check";
    this.installStartedAt = this.now();
    this.ticker = setInterval(() => this.requestRender(), INSTALL_TICK_MS);
    this.ticker.unref?.();
    this.refreshSurface();
    void this.runInstallQueue();
  }

  private async runInstallQueue(): Promise<void> {
    while (this.installIndex < this.installQueue.length) {
      const target = this.installQueue[this.installIndex];
      if (target === undefined) break;
      this.selectedName = target.row.entry.name;
      this.installStage = "check";
      this.installStartedAt = this.now();
      this.refreshSurface();
      let result: { readonly message: string; readonly ok: boolean };
      try {
        const installRow =
          target.source === target.row.source
            ? target.row
            : { ...target.row, source: target.source };
        result = await this.performInstall(installRow, (stage) => {
          this.installStage = stage;
          this.refreshSurface();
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
    this.resultActions?.dispose();
    this.resultActions = createResultActionBar({
      theme: this.actionTheme(),
      onClose: () => this.done(this.installResult()),
    });
    this.refreshSurface();
  }

  private showInstallResult(result: PickerInstallResult): void {
    this.stopTicker();
    this.installQueue = [];
    this.installIndex = 0;
    this.installResults = [result];
    this.mode = "result";
    this.resultActions?.dispose();
    this.resultActions = createResultActionBar({
      theme: this.actionTheme(),
      onClose: () => this.done(this.installResult()),
    });
    this.refreshSurface();
  }

  private stopTicker(): void {
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
  }

  private async loadPickerItems(signal: AbortSignal) {
    if (this.loadCatalog === undefined) return pickerItems(this.rows, this.selectedNames);
    const snapshot = await this.loadCatalog(signal);
    if (signal.aborted) return pickerItems(this.rows, this.selectedNames);
    this.rows = [...snapshot.rows].toSorted(comparePickerRows);
    this.tokenFacts = snapshot.tokenFacts;
    this.catalogNote = snapshot.catalogNote;
    this.debugInstallAll = snapshot.debugInstallAll;
    const availableNames = new Set(this.rows.map((row) => row.entry.name));
    for (const name of this.selectedNames) {
      if (!availableNames.has(name)) this.selectedNames.delete(name);
    }
    return pickerItems(this.rows, this.selectedNames);
  }

  private async refreshCatalog(): Promise<void> {
    await this.surface.refresh();
    this.selectedName = this.surface.getSelection()?.value ?? "";
    this.refreshSurface();
  }

  private renderPane(name: string, width: number, focused: boolean): readonly string[] {
    const row = this.rows.find((candidate) => candidate.entry.name === name);
    const detailState = { detailFocused: focused, detailScrollTop: 0 };
    const renderWidth = this.mode === "browse" ? width : Math.max(width, 240);
    const lines = renderPickerPane({
      mode: this.mode,
      row,
      width: renderWidth,
      budget: Math.max(20, this.viewportRows ?? pickerViewportRows()),
      fg: this.fg,
      tokenFacts: this.tokenFacts,
      detailState,
      confirmKind: this.confirmKind,
      confirmAction: this.confirmActionIndex(),
      installStage: this.installStage,
      elapsedMs: this.now() - this.installStartedAt,
      installQueueLength: this.installQueue.length,
      installIndex: this.installIndex,
      installResults: this.installResults,
      installAllCount: this.installAllTargets.length,
    });
    const actionRows =
      this.mode === "confirm"
        ? this.confirmKind === "install"
          ? 4
          : 2
        : this.mode === "bulk-confirm"
          ? 2
          : this.mode === "result"
            ? 1
            : 0;
    const content =
      actionRows === 0 ? lines : lines.slice(0, Math.max(0, lines.length - actionRows));
    return content.flatMap((line) => wrapTextWithAnsi(line, Math.max(1, width)));
  }

  private renderFooter(width: number, context?: RenderContext): readonly string[] {
    const actions = this.footerActions();
    const actionLines = actions?.render(width, context) ?? [];
    return [
      ...actionLines,
      ...renderPickerFooter({
        fg: this.fg,
        width,
        mode: this.mode,
        searchQuery: this.surface.query,
        detailFocused: this.surface?.activePaneIndex === 1,
        row: this.selectedRow(),
        selectedCount: this.selectedNames.size,
        debugInstallAll:
          this.debugInstallAll &&
          this.rows.some((row) => rowAction(row) === "install" && row.localSource !== undefined),
      }),
    ];
  }

  private footerActions(): Component | undefined {
    if (this.mode === "browse") return this.browseActions;
    if (this.mode === "confirm") return this.confirmActions;
    if (this.mode === "bulk-confirm") return this.bulkConfirmActions;
    if (this.mode === "result") return this.resultActions;
    return undefined;
  }

  private confirmActionIndex(): ConfirmAction {
    const index =
      this.mode === "bulk-confirm"
        ? this.bulkConfirmActions?.activeIndex
        : this.confirmActions?.activeIndex;
    return index === 1 || index === 2 || index === 3 ? index : 0;
  }

  private refreshSurface(): void {
    this.surface.invalidate();
    this.requestRender();
  }

  private actionTheme() {
    return {
      action: (text: string): string => this.fg("dim", text),
      focused: (text: string): string => this.fg("accent", text),
      disabled: (text: string): string => this.fg("muted", text),
      legend: (text: string): string => this.fg("dim", text),
      emptyState: (text: string): string => this.fg("muted", text),
    };
  }

  private browseState(): BrowseActionState {
    const row = this.selectedRow();
    return {
      action: row === undefined ? "none" : rowAction(row),
      selectedCount: this.selectedNames.size,
      debugInstallAll: this.debugInstallAll,
    };
  }

  private handleBrowseAction(action: BrowseAction): void {
    if (action === "toggle") this.toggleSelected();
    else if (action === "install-selected") this.beginBatchInstall();
    else if (action === "refresh") void this.refreshCatalog();
    else this.beginInstallAll();
  }

  private handleInstallConfirmAction(action: ConfirmAction): void {
    if (action === 3) {
      this.leaveConfirm();
      return;
    }
    const row = this.selectedRow();
    if (row === undefined) return;
    const method = action === 1 ? "git" : action === 2 ? "local" : "npm";
    const source = installSourceForRow(row, method);
    if (source === undefined) {
      this.showInstallResult({
        name: row.entry.name,
        source: row.source,
        message: `ext cannot install ${row.entry.name} - catalog has no ${method} source`,
        ok: false,
      });
      return;
    }
    this.startInstall(row, source);
  }

  private handleRemoveConfirmAction(action: ConfirmAction): void {
    if (action === 1) {
      this.leaveConfirm();
      return;
    }
    const row = this.selectedRow();
    if (row !== undefined) this.completeRemove(row);
  }

  private installResult(): PickerResult | undefined {
    return buildInstallResult(this.installResults);
  }
}
