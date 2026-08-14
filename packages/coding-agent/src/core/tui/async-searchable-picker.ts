import {
  type CancelClaim,
  type Component,
  getKeybindings,
  type PointerIntent,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { AsyncStateView, type AsyncStateTheme } from "./async-state.ts";
import type { PickerItem, PickerSelection } from "./picker.ts";
import { SearchablePicker, type SearchablePickerOptions } from "./searchable-picker.ts";
import { clampLines } from "./width.ts";

const DEFAULT_DETAIL_ROWS = 4;
const DEFAULT_REGION_PREFIX = "async-searchable-picker";

export interface AsyncSearchablePickerLoadContext {
  readonly signal: AbortSignal;
}

export type AsyncSearchablePickerState<Value> =
  | { readonly status: "loading" }
  | { readonly status: "empty"; readonly items: readonly PickerItem<Value>[] }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "results"; readonly items: readonly PickerItem<Value>[] };

type DistributiveOmit<Union, Keys extends PropertyKey> = Union extends unknown
  ? Omit<Union, Keys>
  : never;

export type AsyncSearchablePickerOptions<Value> = DistributiveOmit<
  SearchablePickerOptions<Value>,
  "items"
> & {
  readonly items?: readonly PickerItem<Value>[];
  readonly loadItems: (
    context: AsyncSearchablePickerLoadContext,
  ) => Promise<readonly PickerItem<Value>[]>;
  readonly autoLoad?: boolean;
  readonly requestRender?: () => void;
  readonly stateTheme?: AsyncStateTheme;
  readonly loadingLabel?: string;
  readonly renderDetail?: (
    selection: PickerSelection<Value>,
    width: number,
    context?: RenderContext,
  ) => string[];
  readonly detailRows?: number;
  readonly regionIdPrefix?: string;
};

interface ActionRegion {
  readonly id: "retry" | "cancel";
  readonly column: number;
  readonly width: number;
}

interface StateActions {
  readonly line: string;
  readonly regions: readonly ActionRegion[];
}

function normalizedDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string" && error.trim() !== "") return error;
  return "unable to load options";
}

function errorActions(width: number): StateActions | undefined {
  if (width >= 20) {
    const retry = "r retry";
    const separator = " · ";
    const cancel = "esc cancel";
    return {
      line: `${retry}${separator}${cancel}`,
      regions: [
        { id: "retry", column: 0, width: visibleWidth(retry) },
        {
          id: "cancel",
          column: visibleWidth(`${retry}${separator}`),
          width: visibleWidth(cancel),
        },
      ],
    };
  }
  if (width >= 11) {
    const retry = "r retry";
    const separator = " ";
    const cancel = "esc";
    return {
      line: `${retry}${separator}${cancel}`,
      regions: [
        { id: "retry", column: 0, width: visibleWidth(retry) },
        {
          id: "cancel",
          column: visibleWidth(`${retry}${separator}`),
          width: visibleWidth(cancel),
        },
      ],
    };
  }
  if (width >= 5) {
    return {
      line: "r esc",
      regions: [
        { id: "retry", column: 0, width: 1 },
        { id: "cancel", column: 2, width: 3 },
      ],
    };
  }
  if (width >= 3) {
    return { line: "esc", regions: [{ id: "cancel", column: 0, width: 3 }] };
  }
  return undefined;
}

function loadingActions(width: number): StateActions | undefined {
  if (width >= 10) {
    return {
      line: "esc cancel",
      regions: [{ id: "cancel", column: 0, width: 10 }],
    };
  }
  if (width >= 3) {
    return { line: "esc", regions: [{ id: "cancel", column: 0, width: 3 }] };
  }
  return undefined;
}

/** A typed searchable picker with abortable loading and deterministic async states. */
export class AsyncSearchablePicker<Value> implements Component {
  readonly inputLayer: TuiInputLayer;

  private readonly options: AsyncSearchablePickerOptions<Value>;
  private readonly picker: SearchablePicker<Value>;
  private readonly stateView: AsyncStateView<void>;
  private readonly stateTheme: AsyncStateTheme;
  private readonly regionIdPrefix: string;
  private state: AsyncSearchablePickerState<Value>;
  private items: readonly PickerItem<Value>[];
  private requestGeneration = 0;
  private controller: AbortController | undefined;
  private disposed = false;

  constructor(options: AsyncSearchablePickerOptions<Value>) {
    this.options = options;
    this.items = [...(options.items ?? [])];
    this.state =
      this.items.length === 0
        ? { status: "empty", items: this.items }
        : { status: "results", items: this.items };
    this.stateTheme = options.stateTheme ?? {};
    this.regionIdPrefix = options.regionIdPrefix ?? DEFAULT_REGION_PREFIX;
    this.picker = this.createPicker(this.items);
    this.stateView = new AsyncStateView<void>({
      theme: this.stateTheme,
      loadingLabel: options.loadingLabel ?? "loading options",
    });
    this.inputLayer = {
      pointerPolicy: this.picker.inputLayer.pointerPolicy,
      ...(this.picker.inputLayer.wantsKeyRelease === undefined
        ? {}
        : { wantsKeyRelease: this.picker.inputLayer.wantsKeyRelease }),
      handleInput: (event): void => this.handleEvent(event),
    };

    if (options.autoLoad !== false) void this.refresh();
  }

  get currentState(): AsyncSearchablePickerState<Value> {
    return this.state;
  }

  get cancelClaim(): CancelClaim {
    return this.picker.cancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  getItems(): readonly PickerItem<Value>[] {
    return this.items;
  }

  getQuery(): string {
    return this.picker.getQuery();
  }

  getSelection(): PickerSelection<Value> | undefined {
    return this.picker.getSelection();
  }

  setQuery(query: string): void {
    if (this.disposed) return;
    const previous = this.picker.getQuery();
    this.picker.setQuery(query);
    if (this.picker.getQuery() !== previous) this.requestRender();
  }

  setItems(items: readonly PickerItem<Value>[]): void {
    if (this.disposed) return;
    this.supersedeRequest();
    this.applyItems(items);
  }

  updateItems(update: (items: readonly PickerItem<Value>[]) => readonly PickerItem<Value>[]): void {
    if (this.disposed) return;
    this.setItems(update(this.items));
  }

  async refresh(): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.requestGeneration;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.state = { status: "loading" };
    this.stateView.setState({ status: "loading" });
    this.requestRender();

    try {
      const items = await this.options.loadItems({ signal: controller.signal });
      if (!this.isCurrentRequest(generation, controller)) return;
      this.applyItems(items);
    } catch (error: unknown) {
      if (!this.isCurrentRequest(generation, controller)) return;
      const message = errorMessage(error);
      this.state = { status: "error", message };
      this.stateView.setState({ status: "error", message });
      this.requestRender();
    } finally {
      if (this.isCurrentRequest(generation, controller)) this.controller = undefined;
    }
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    if (this.state.status === "loading") {
      if (this.isCancel(data)) this.cancel();
      return;
    }
    if (this.state.status === "error") {
      if (this.isCancel(data)) {
        this.cancel();
        return;
      }
      if (data === "r" || data === "\r" || data === "\n") void this.refresh();
      return;
    }

    const previousQuery = this.picker.getQuery();
    this.picker.handleInput(data);
    if (this.picker.getQuery() !== previousQuery) this.requestRender();
  }

  invalidate(): void {
    this.picker.invalidate();
    this.stateView.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.requestGeneration++;
    this.controller?.abort();
    this.controller = undefined;
    this.picker.dispose();
    this.stateView.dispose();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, normalizedDimension(rows), context);
  }

  private createPicker(items: readonly PickerItem<Value>[]): SearchablePicker<Value> {
    const options = this.options;
    const common = {
      items,
      onSelect: (selection: PickerSelection<Value>): void => {
        options.onSelect(selection);
      },
      onCancel: (): void => this.cancel(),
      onSelectionChange: (selection: PickerSelection<Value>): void => {
        options.onSelectionChange?.(selection);
        this.requestRender();
      },
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.emptyState === undefined ? {} : { emptyState: options.emptyState }),
      ...(options.theme === undefined ? {} : { theme: options.theme }),
      ...(options.layout === undefined ? {} : { layout: options.layout }),
      ...(options.maxVisibleRows === undefined ? {} : { maxVisibleRows: options.maxVisibleRows }),
      ...(options.legend === undefined ? {} : { legend: options.legend }),
      ...(options.initialQuery === undefined ? {} : { initialQuery: options.initialQuery }),
      ...(options.noMatches === undefined ? {} : { noMatches: options.noMatches }),
      ...(options.searchText === undefined ? {} : { searchText: options.searchText }),
      ...(options.matchesQuery === undefined ? {} : { matchesQuery: options.matchesQuery }),
    };
    if ("selectedValue" in options) {
      const selectedIndex = items.findIndex((item) => Object.is(item.value, options.selectedValue));
      return new SearchablePicker<Value>({ ...common, selectedIndex });
    }
    if (options.selectedIndex !== undefined) {
      return new SearchablePicker<Value>({ ...common, selectedIndex: options.selectedIndex });
    }
    return new SearchablePicker<Value>(common);
  }

  private applyItems(items: readonly PickerItem<Value>[]): void {
    this.items = [...items];
    this.picker.setItems(this.items);
    this.state =
      this.items.length === 0
        ? { status: "empty", items: this.items }
        : { status: "results", items: this.items };
    this.requestRender();
  }

  private supersedeRequest(): void {
    this.requestGeneration++;
    this.controller?.abort();
    this.controller = undefined;
  }

  private isCurrentRequest(generation: number, controller: AbortController): boolean {
    return (
      !this.disposed &&
      generation === this.requestGeneration &&
      this.controller === controller &&
      !controller.signal.aborted
    );
  }

  private cancel(): void {
    if (this.disposed) return;
    this.supersedeRequest();
    this.options.onCancel();
  }

  private isCancel(data: string): boolean {
    return data === "q" || getKeybindings().matches(data, "tui.select.cancel");
  }

  private handleEvent(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    if (this.state.status === "empty" || this.state.status === "results") {
      this.picker.inputLayer.handleInput(event);
    }
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const columns = normalizedDimension(width);
    if (this.state.status === "loading" || this.state.status === "error") {
      return this.renderState(columns, rows, context);
    }
    return this.renderPicker(columns, rows, context);
  }

  private renderState(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const actions = this.state.status === "error" ? errorActions(width) : loadingActions(width);
    const showActions = actions !== undefined && (rows === undefined || rows >= 2);
    const stateRows = rows === undefined ? undefined : Math.max(1, rows - Number(showActions));
    const stateLines =
      stateRows === undefined
        ? this.stateView.render(width, context)
        : this.stateView.renderViewport(width, stateRows, context);
    if (!showActions || actions === undefined) return clampLines(stateLines, width);

    const actionRow = stateLines.length;
    for (const region of actions.regions) {
      context?.publish({
        id: `${this.regionIdPrefix}-${region.id}`,
        column: region.column,
        row: actionRow,
        width: Math.min(region.width, Math.max(0, width - region.column)),
        height: 1,
        clickOnly: true,
        handlePointer: (intent): void => this.handleActionPointer(region.id, intent),
      });
    }
    const actionLine = this.stateTheme.retry?.(actions.line) ?? actions.line;
    const lines = [...stateLines, actionLine];
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), width);
  }

  private renderPicker(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const selection = this.picker.getSelection();
    if (selection === undefined || this.options.renderDetail === undefined) {
      return rows === undefined
        ? this.picker.render(width, context)
        : this.picker.renderViewport(width, rows, context);
    }

    if (rows === undefined) {
      const pickerLines = this.picker.render(width, context);
      const detail = this.options.renderDetail(
        selection,
        width,
        context?.offset(pickerLines.length),
      );
      return clampLines([...pickerLines, ...detail], width);
    }

    const detailRows = Math.min(
      normalizedDimension(this.options.detailRows ?? DEFAULT_DETAIL_ROWS),
      Math.max(0, rows - 2),
    );
    if (detailRows === 0) return this.picker.renderViewport(width, rows, context);
    const pickerLines = this.picker.renderViewport(width, rows - detailRows, context);
    const detail = this.options
      .renderDetail(selection, width, context?.offset(pickerLines.length))
      .slice(0, detailRows);
    return clampLines([...pickerLines, ...detail].slice(0, rows), width);
  }

  private handleActionPointer(action: "retry" | "cancel", intent: PointerIntent): void {
    if (intent.copyMode || this.disposed) return;
    if (intent.kind === "dismiss") {
      this.cancel();
      return;
    }
    if (intent.kind !== "activate") return;
    if (action === "retry") void this.refresh();
    else this.cancel();
  }

  private requestRender(): void {
    if (!this.disposed) this.options.requestRender?.();
  }
}
