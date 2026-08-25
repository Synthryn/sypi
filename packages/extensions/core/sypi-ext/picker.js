import { getKeybindings, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import { PickerSurface } from "./picker-layout.js";
import {
  authorText,
  batchInstallSourceForRow,
  comparePickerRows,
  INSTALL_TICK_MS,
  installSourceForRow,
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
} from "./picker-support.js";
import { buildInstallResult, renderPickerFooter, renderPickerPane } from "./picker-render.js";
import {
  createBrowseActionBar,
  createBulkConfirmActionBar,
  createInstallConfirmActionBar,
  createPickerCancelClaim,
  createPickerInputLayer,
  createRemoveConfirmActionBar,
  createResultActionBar,
  isBrowseActionKey,
} from "./picker-input.js";
export {
  authorText,
  licenseText,
  measureTokenFacts,
  requirementDisclosure,
  toolWireTokens,
  trustDisclosure,
  trustLine,
};
export class ExtensionPicker {
  rows;
  tokenFacts;
  fg;
  bold;
  requestRender;
  done;
  performInstall;
  performRemove;
  loadCatalog;
  catalogNote;
  now;
  mode = "browse";
  confirmKind = "install";
  debugInstallAll;
  selectedName;
  selectedNames = new Set();
  installStage = "check";
  installStartedAt = 0;
  ticker;
  installQueue = [];
  installAllTargets = [];
  installIndex = 0;
  installResults = [];
  viewportRows;
  browseActions;
  confirmActions;
  bulkConfirmActions;
  resultActions;
  surface;
  inputLayer = createPickerInputLayer((data) => this.handleInput(data));
  cancelClaim = createPickerCancelClaim(
    () => this.mode === "confirm" || this.mode === "bulk-confirm" || this.mode === "result",
    (data) => this.handleInput(data),
  );
  constructor(options) {
    this.rows = [...options.rows].toSorted(comparePickerRows);
    this.tokenFacts = options.tokenFacts;
    this.fg = options.fg;
    this.bold = options.bold ?? ((text) => text);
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
    this.surface = new PickerSurface({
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
  handleInput(data) {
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
  invalidate() {
    this.surface.invalidate();
  }
  dispose() {
    this.stopTicker();
    this.browseActions.dispose();
    this.confirmActions?.dispose();
    this.bulkConfirmActions?.dispose();
    this.resultActions?.dispose();
    this.surface.dispose();
  }
  setViewportRows(rows) {
    this.viewportRows = Math.max(1, Math.floor(rows));
  }
  render(width, context) {
    return this.surface.render(width, context);
  }
  selectedRow() {
    return this.rows.find((row) => row.entry.name === this.selectedName);
  }
  selectRow(selection, activate) {
    this.selectedName = selection?.value ?? "";
    if (activate && selection !== undefined) {
      const row = this.selectedRow();
      if (row !== undefined) this.beginAction(row);
    }
    this.requestRender();
  }
  handleBrowseInput(key) {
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
  cancelBrowse() {
    if (this.surface.query !== "") {
      this.surface.setQuery("");
      this.requestRender();
      return;
    }
    this.done(undefined);
  }
  beginAction(row) {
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
  handleConfirmInput(key) {
    if (key === "\t" || key === "\u001b[Z") {
      this.leaveConfirm();
      return;
    }
    this.confirmActions?.handleInput(key);
    this.refreshSurface();
  }
  handleBulkConfirmInput(key) {
    this.bulkConfirmActions?.handleInput(key);
    this.refreshSurface();
  }
  leaveConfirm() {
    this.mode = "browse";
    this.installAllTargets = [];
    this.surface.setActivePane(0);
    this.refreshSurface();
  }
  toggleSelected() {
    const row = this.selectedRow();
    if (row === undefined || rowAction(row) !== "install") return;
    if (this.selectedNames.has(row.entry.name)) this.selectedNames.delete(row.entry.name);
    else this.selectedNames.add(row.entry.name);
    this.surface.updateItems(() => pickerItems(this.rows, this.selectedNames));
    this.refreshSurface();
  }
  beginBatchInstall() {
    const targets = this.rows
      .filter((row) => this.selectedNames.has(row.entry.name) && rowAction(row) === "install")
      .map((row) => ({ row, source: batchInstallSourceForRow(row) }));
    if (targets.length === 0) return;
    this.selectedNames.clear();
    this.startInstallQueue(targets);
  }
  beginInstallAll() {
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
  completeRemove(row) {
    const result = this.performRemove(row);
    this.done({ source: row.source, message: result.message, ok: result.ok });
  }
  startInstall(row, source) {
    this.selectedNames.delete(row.entry.name);
    this.startInstallQueue([{ row: source === row.source ? row : { ...row, source }, source }]);
  }
  startInstallQueue(targets) {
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
  async runInstallQueue() {
    while (this.installIndex < this.installQueue.length) {
      const target = this.installQueue[this.installIndex];
      if (target === undefined) break;
      this.selectedName = target.row.entry.name;
      this.installStage = "check";
      this.installStartedAt = this.now();
      this.refreshSurface();
      let result;
      try {
        const installRow =
          target.source === target.row.source
            ? target.row
            : { ...target.row, source: target.source };
        result = await this.performInstall(installRow, (stage) => {
          this.installStage = stage;
          this.refreshSurface();
        });
      } catch (error) {
        result = {
          message: `ext install failed for ${target.source}: ${error instanceof Error ? error.message : String(error)}`,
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
  showInstallResult(result) {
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
  stopTicker() {
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
  }
  async loadPickerItems(signal) {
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
  async refreshCatalog() {
    await this.surface.refresh();
    this.selectedName = this.surface.getSelection()?.value ?? "";
    this.refreshSurface();
  }
  renderPane(name, width, focused) {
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
  renderFooter(width, context) {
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
  footerActions() {
    if (this.mode === "browse") return this.browseActions;
    if (this.mode === "confirm") return this.confirmActions;
    if (this.mode === "bulk-confirm") return this.bulkConfirmActions;
    if (this.mode === "result") return this.resultActions;
    return undefined;
  }
  confirmActionIndex() {
    const index =
      this.mode === "bulk-confirm"
        ? this.bulkConfirmActions?.activeIndex
        : this.confirmActions?.activeIndex;
    return index === 1 || index === 2 || index === 3 ? index : 0;
  }
  refreshSurface() {
    this.surface.invalidate();
    this.requestRender();
  }
  actionTheme() {
    return {
      action: (text) => this.fg("dim", text),
      focused: (text) => this.fg("accent", text),
      disabled: (text) => this.fg("muted", text),
      legend: (text) => this.fg("dim", text),
      emptyState: (text) => this.fg("muted", text),
    };
  }
  browseState() {
    const row = this.selectedRow();
    return {
      action: row === undefined ? "none" : rowAction(row),
      selectedCount: this.selectedNames.size,
      debugInstallAll: this.debugInstallAll,
    };
  }
  handleBrowseAction(action) {
    if (action === "toggle") this.toggleSelected();
    else if (action === "install-selected") this.beginBatchInstall();
    else if (action === "refresh") void this.refreshCatalog();
    else this.beginInstallAll();
  }
  handleInstallConfirmAction(action) {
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
  handleRemoveConfirmAction(action) {
    if (action === 1) {
      this.leaveConfirm();
      return;
    }
    const row = this.selectedRow();
    if (row !== undefined) this.completeRemove(row);
  }
  installResult() {
    return buildInstallResult(this.installResults);
  }
}
