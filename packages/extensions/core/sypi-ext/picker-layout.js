import {
  AsyncSearchablePicker,
  BoardShell,
  ListDetail,
  TextPrompt,
  createPickerTheme,
  splitPane,
} from "@synthryn/sypi-coding-agent/extension-api";
/** Render only the result rows because TextPrompt owns the visible query input. */
class SearchResults {
  picker;
  constructor(picker) {
    this.picker = picker;
  }
  get inputLayer() {
    return this.picker.inputLayer;
  }
  get cancelClaim() {
    return this.picker.cancelClaim;
  }
  get pointerPolicy() {
    return this.picker.pointerPolicy;
  }
  render(width, context) {
    const inputRows = this.hasEmbeddedPrompt() ? 1 : 0;
    return this.withQueryEmptyState(
      this.picker.render(width, context?.offset(-inputRows)).slice(inputRows),
    );
  }
  renderViewport(width, rows, context) {
    const inputRows = this.hasEmbeddedPrompt() ? 1 : 0;
    return this.withQueryEmptyState(
      this.picker
        .renderViewport(width, Math.max(1, rows + inputRows), context?.offset(-inputRows))
        .slice(inputRows, inputRows + Math.max(0, rows)),
    );
  }
  invalidate() {
    this.picker.invalidate();
  }
  hasEmbeddedPrompt() {
    const status = this.picker.currentState.status;
    return status === "empty" || status === "results";
  }
  withQueryEmptyState(lines) {
    const query = this.picker.getQuery().trim();
    if (query === "") return [...lines];
    return lines.map((line) => line.replace("no extensions match", `no extensions match ${query}`));
  }
}
/** Shared catalog search, responsive inspector, and board chrome. */
export class PickerSurface {
  inputLayer;
  cancelClaim;
  options;
  prompt;
  picker;
  detail;
  panes;
  shell;
  detailItem;
  notifiedSelection;
  selectionInitialized = false;
  disposed = false;
  constructor(options) {
    this.options = options;
    const pickerTheme = createPickerTheme(options.theme);
    this.picker = new AsyncSearchablePicker({
      items: options.items,
      loadItems: ({ signal }) => options.loadItems(signal),
      autoLoad: false,
      requestRender: options.requestRender,
      matchesQuery: options.matchesQuery,
      emptyState: options.emptyState,
      noMatches: options.noMatches,
      theme: pickerTheme,
      legend: false,
      maxVisibleRows: 200,
      layout: { regionIdPrefix: "select-item", minPrimaryColumnWidth: 18 },
      onSelect: options.onSelect,
      onCancel: options.onCancel,
      onSelectionChange: (selection) => {
        this.publishSelection(selection);
      },
    });
    this.prompt = new TextPrompt({
      theme: options.theme,
      placeholder: options.promptPlaceholder ?? "search extensions",
      submitLabel: "open",
      cancelLabel: "close",
      regionIdPrefix: "extension-picker-search",
      requestRender: options.requestRender,
      onChange: (query) => {
        this.picker.setQuery(query);
        this.publishSelection(this.picker.getSelection());
      },
      onSubmit: () => this.picker.handleInput("\r"),
      onCancel: options.onCancel,
    });
    this.detail = new ListDetail({
      items: this.detailItems(this.picker.getSelection()),
      renderDetail: options.renderDetail,
      onCancel: options.onCancel,
      listLegend: false,
      listTheme: pickerTheme,
      listLayout: { regionIdPrefix: "extension-picker-detail-item" },
      detailEmptyState: options.detailEmptyState,
      detailScrollbar: "auto",
      ...(options.detailOverflowHint === undefined
        ? {}
        : { detailOverflowHint: options.detailOverflowHint }),
      maxVisibleRows: 200,
      breakpoint: Number.MAX_SAFE_INTEGER,
      narrowMode: "active",
      activePane: "detail",
      id: "extension-picker-detail",
    });
    const initialSelection = this.picker.getSelection();
    this.detailItem = initialSelection?.item;
    this.notifiedSelection =
      initialSelection === undefined ? undefined : { value: initialSelection.value };
    this.selectionInitialized = true;
    const searchResults = new SearchResults(this.picker);
    this.panes = splitPane(
      [
        {
          component: searchResults,
          ownership: "borrowed",
          size: { kind: "fixed", columns: 45 },
        },
        {
          component: this.detail,
          ownership: "borrowed",
          size: { kind: "fraction", fraction: 1, minimum: 30 },
        },
      ],
      { breakpoint: 65, gap: 3, narrowMode: "active" },
    );
    this.shell = new BoardShell({
      header: (width, context) => this.renderHeader(width, context),
      body: this.panes,
      footer: (width, context) => [...options.footer(width, context)],
      placement: "anchored",
      minimumBodyRows: 2,
      childOwnership: "borrowed",
    });
    this.inputLayer = {
      get pointerPolicy() {
        return "full";
      },
      directPointer: true,
      handleInput: (event) => this.panes.inputLayer.handleInput(event),
    };
    this.cancelClaim = this.panes.cancelClaim;
  }
  get pointerPolicy() {
    return this.inputLayer.pointerPolicy;
  }
  get query() {
    return this.prompt.getValue();
  }
  get activePaneIndex() {
    return this.panes.activePaneIndex;
  }
  getSelection() {
    return this.picker.getSelection();
  }
  getItems() {
    return this.picker.getItems();
  }
  setItems(items) {
    if (this.disposed) return;
    this.picker.setItems(items);
    this.publishSelection(this.picker.getSelection());
  }
  updateItems(update) {
    if (this.disposed) return;
    this.picker.updateItems(update);
    this.publishSelection(this.picker.getSelection());
  }
  setQuery(query) {
    if (this.disposed) return;
    this.prompt.setValue(query);
  }
  setActivePane(index) {
    return this.panes.setActivePane(index);
  }
  focusNext() {
    return this.panes.focusNext();
  }
  focusPrevious() {
    return this.panes.focusPrevious();
  }
  handleSearchInput(data) {
    if (!this.disposed) this.prompt.handleInput(data);
  }
  handlePaneInput(data) {
    if (!this.disposed) this.panes.inputLayer.handleInput({ type: "key", data });
  }
  async refresh() {
    if (this.disposed) return;
    await this.picker.refresh();
    this.publishSelection(this.picker.getSelection());
  }
  render(width, context) {
    this.publishSelection(this.picker.getSelection());
    return this.shell.renderViewport(width, this.options.viewportRows(), context);
  }
  renderViewport(width, rows, context) {
    this.publishSelection(this.picker.getSelection());
    return this.shell.renderViewport(width, rows, context);
  }
  invalidate() {
    this.prompt.invalidate();
    this.detail.invalidate();
    this.shell.invalidate();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.prompt.dispose();
    this.picker.dispose();
    this.detail.dispose();
    this.panes.dispose();
    this.shell.dispose();
  }
  renderHeader(width, context) {
    const header = [...this.options.header(width)];
    if (!this.options.promptVisible()) return header;
    return [...header, ...this.prompt.renderViewport(width, 1, context?.offset(header.length))];
  }
  syncDetail(selection) {
    if (selection?.item === this.detailItem) return;
    this.detailItem = selection?.item;
    this.detail.setItems(this.detailItems(selection));
    this.detail.invalidate();
  }
  publishSelection(selection) {
    this.syncDetail(selection);
    const unchanged =
      this.selectionInitialized &&
      (selection === undefined
        ? this.notifiedSelection === undefined
        : this.notifiedSelection !== undefined &&
          Object.is(selection.value, this.notifiedSelection.value));
    if (unchanged) return;
    this.selectionInitialized = true;
    this.notifiedSelection = selection === undefined ? undefined : { value: selection.value };
    this.options.onSelectionChange(selection);
  }
  detailItems(selection) {
    return selection === undefined ? [] : [selection.item];
  }
}
