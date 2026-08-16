import {
  AsyncSearchablePicker,
  BoardShell,
  ListDetail,
  TextPrompt,
  createPickerTheme,
  splitPane,
  type BoundTheme,
  type ListDetailRenderContext,
  type PickerItem,
  type PickerSelection,
  type SearchablePickerOptions,
  type SplitPaneComponent,
} from "@synthryn/sypi-coding-agent/extension-api";
import type {
  CancelClaim,
  Component,
  PointerPolicy,
  RenderContext,
  TuiInputLayer,
} from "@synthryn/sypi-tui";

export interface PickerSurfaceTheme extends BoundTheme {
  readonly bold: (text: string) => string;
}

export interface PickerSurfaceOptions<Value> {
  readonly items: readonly PickerItem<Value>[];
  readonly loadItems: (signal: AbortSignal) => Promise<readonly PickerItem<Value>[]>;
  readonly matchesQuery: NonNullable<SearchablePickerOptions<Value>["matchesQuery"]>;
  readonly theme: PickerSurfaceTheme;
  readonly requestRender: () => void;
  readonly onSelect: (selection: PickerSelection<Value>) => void;
  readonly onSelectionChange: (selection: PickerSelection<Value> | undefined) => void;
  readonly onCancel: () => void;
  readonly renderDetail: (
    selection: PickerSelection<Value>,
    context: ListDetailRenderContext,
  ) => readonly string[];
  readonly header: (width: number) => readonly string[];
  readonly footer: (width: number, context?: RenderContext) => readonly string[];
  readonly promptVisible: () => boolean;
  readonly promptPlaceholder?: string;
  readonly emptyState: string;
  readonly noMatches: string;
  readonly detailEmptyState: string;
  readonly detailOverflowHint?: string;
  readonly viewportRows: () => number;
}

/** Render only the result rows because TextPrompt owns the visible query input. */
class SearchResults<Value> implements Component {
  private readonly picker: AsyncSearchablePicker<Value>;

  constructor(picker: AsyncSearchablePicker<Value>) {
    this.picker = picker;
  }

  get inputLayer(): TuiInputLayer {
    return this.picker.inputLayer;
  }

  get cancelClaim(): CancelClaim {
    return this.picker.cancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  render(width: number, context?: RenderContext): string[] {
    const inputRows = this.hasEmbeddedPrompt() ? 1 : 0;
    return this.withQueryEmptyState(
      this.picker.render(width, context?.offset(-inputRows)).slice(inputRows),
    );
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const inputRows = this.hasEmbeddedPrompt() ? 1 : 0;
    return this.withQueryEmptyState(
      this.picker
        .renderViewport(width, Math.max(1, rows + inputRows), context?.offset(-inputRows))
        .slice(inputRows, inputRows + Math.max(0, rows)),
    );
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  private hasEmbeddedPrompt(): boolean {
    const status = this.picker.currentState.status;
    return status === "empty" || status === "results";
  }

  private withQueryEmptyState(lines: readonly string[]): string[] {
    const query = this.picker.getQuery().trim();
    if (query === "") return [...lines];
    return lines.map((line) => line.replace("no extensions match", `no extensions match ${query}`));
  }
}

/** Shared catalog search, responsive inspector, and board chrome. */
export class PickerSurface<Value> implements Component {
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;

  private readonly options: PickerSurfaceOptions<Value>;
  private readonly prompt: TextPrompt;
  private readonly picker: AsyncSearchablePicker<Value>;
  private readonly detail: ListDetail<Value>;
  private readonly panes: SplitPaneComponent;
  private readonly shell: BoardShell;
  private detailItem: PickerItem<Value> | undefined;
  private notifiedSelection: { readonly value: Value } | undefined;
  private selectionInitialized = false;
  private disposed = false;

  constructor(options: PickerSurfaceOptions<Value>) {
    this.options = options;
    const pickerTheme = createPickerTheme(options.theme);
    this.picker = new AsyncSearchablePicker<Value>({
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
      onSelectionChange: (selection): void => {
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
      onChange: (query): void => {
        this.picker.setQuery(query);
        this.publishSelection(this.picker.getSelection());
      },
      onSubmit: (): void => this.picker.handleInput("\r"),
      onCancel: options.onCancel,
    });
    this.detail = new ListDetail<Value>({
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
      get pointerPolicy(): PointerPolicy {
        return "full";
      },
      directPointer: true,
      handleInput: (event): void => this.panes.inputLayer.handleInput(event),
    };
    this.cancelClaim = this.panes.cancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  get query(): string {
    return this.prompt.getValue();
  }

  get activePaneIndex(): number {
    return this.panes.activePaneIndex;
  }

  getSelection(): PickerSelection<Value> | undefined {
    return this.picker.getSelection();
  }

  getItems(): readonly PickerItem<Value>[] {
    return this.picker.getItems();
  }

  setItems(items: readonly PickerItem<Value>[]): void {
    if (this.disposed) return;
    this.picker.setItems(items);
    this.publishSelection(this.picker.getSelection());
  }

  updateItems(update: (items: readonly PickerItem<Value>[]) => readonly PickerItem<Value>[]): void {
    if (this.disposed) return;
    this.picker.updateItems(update);
    this.publishSelection(this.picker.getSelection());
  }

  setQuery(query: string): void {
    if (this.disposed) return;
    this.prompt.setValue(query);
  }

  setActivePane(index: number): boolean {
    return this.panes.setActivePane(index);
  }

  focusNext(): number {
    return this.panes.focusNext();
  }

  focusPrevious(): number {
    return this.panes.focusPrevious();
  }

  handleSearchInput(data: string): void {
    if (!this.disposed) this.prompt.handleInput(data);
  }

  handlePaneInput(data: string): void {
    if (!this.disposed) this.panes.inputLayer.handleInput({ type: "key", data });
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    await this.picker.refresh();
    this.publishSelection(this.picker.getSelection());
  }

  render(width: number, context?: RenderContext): string[] {
    this.publishSelection(this.picker.getSelection());
    return this.shell.renderViewport(width, this.options.viewportRows(), context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    this.publishSelection(this.picker.getSelection());
    return this.shell.renderViewport(width, rows, context);
  }

  invalidate(): void {
    this.prompt.invalidate();
    this.detail.invalidate();
    this.shell.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.prompt.dispose();
    this.picker.dispose();
    this.detail.dispose();
    this.panes.dispose();
    this.shell.dispose();
  }

  private renderHeader(width: number, context?: RenderContext): string[] {
    const header = [...this.options.header(width)];
    if (!this.options.promptVisible()) return header;
    return [...header, ...this.prompt.renderViewport(width, 1, context?.offset(header.length))];
  }

  private syncDetail(selection: PickerSelection<Value> | undefined): void {
    if (selection?.item === this.detailItem) return;
    this.detailItem = selection?.item;
    this.detail.setItems(this.detailItems(selection));
    this.detail.invalidate();
  }

  private publishSelection(selection: PickerSelection<Value> | undefined): void {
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

  private detailItems(selection: PickerSelection<Value> | undefined): readonly PickerItem<Value>[] {
    return selection === undefined ? [] : [selection.item];
  }
}
