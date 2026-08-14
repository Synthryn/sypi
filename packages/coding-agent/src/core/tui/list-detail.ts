import {
  type CancelClaim,
  type Component,
  getKeybindings,
  type PointerPolicy,
  type RenderContext,
  type ScrollbarMode,
  type ScrollViewTheme,
  type SelectListLayoutOptions,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { fitLine } from "./layout.ts";
import { Picker, type PickerItem, type PickerSelection, type PickerTheme } from "./picker.ts";
import { ScrollFrame, type ScrollFrameMessage } from "./scroll-frame.ts";
import {
  splitPane,
  type SplitPaneComponent,
  type SplitPaneConstraint,
  type SplitPaneLayoutMode,
  type SplitPaneNarrowMode,
} from "./split-pane.ts";

export const LIST_DETAIL_BREAKPOINT = 80;

const DEFAULT_VISIBLE_ROWS = 12;
const DEFAULT_ID = "list-detail";

export type ListDetailPane = "list" | "detail";
export type ListDetailItem<Value> = PickerItem<Value>;
export type ListDetailSelection<Value> = PickerSelection<Value>;

export interface ListDetailRenderContext {
  readonly columns: number;
  readonly focused: boolean;
}

export type ListDetailRenderer<Value> = (
  selection: ListDetailSelection<Value>,
  context: ListDetailRenderContext,
) => readonly string[];

interface ListDetailBaseOptions<Value> {
  readonly items: readonly ListDetailItem<Value>[];
  readonly renderDetail: ListDetailRenderer<Value>;
  readonly onCancel: () => void;
  readonly onSelect?: (selection: ListDetailSelection<Value>) => void;
  readonly onSelectionChange?: (selection: ListDetailSelection<Value>) => void;
  readonly id?: string;
  readonly listTitle?: string;
  readonly listEmptyState?: string;
  readonly listLegend?: string | false;
  readonly listTheme?: PickerTheme;
  readonly listLayout?: SelectListLayoutOptions;
  readonly maxVisibleRows?: number;
  readonly detailEmptyState?: string;
  readonly detailScrollbar?: ScrollbarMode | boolean;
  readonly detailScrollbarTheme?: ScrollViewTheme;
  readonly detailOverflowHint?: ScrollFrameMessage;
  readonly resetDetailScrollOnSelection?: boolean;
  readonly breakpoint?: number;
  readonly gap?: number;
  readonly narrowMode?: SplitPaneNarrowMode;
  readonly activePane?: ListDetailPane;
  readonly listSize?: SplitPaneConstraint;
  readonly detailSize?: SplitPaneConstraint;
  readonly onActivePaneChange?: (active: ListDetailPane, previous: ListDetailPane) => void;
}

type ListDetailInitialSelection<Value> =
  | { readonly selectedValue: Value; readonly selectedIndex?: never }
  | { readonly selectedValue?: never; readonly selectedIndex: number }
  | { readonly selectedValue?: never; readonly selectedIndex?: never };

type ListDetailSelectionTarget<Value> =
  | { readonly kind: "value"; readonly value: Value }
  | { readonly kind: "index"; readonly index: number }
  | { readonly kind: "default" };

export type ListDetailOptions<Value> = ListDetailBaseOptions<Value> &
  ListDetailInitialSelection<Value>;

function dimension(value: number, fallback = 1): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

function rowCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function paneAt(index: number): ListDetailPane {
  return index === 1 ? "detail" : "list";
}

function paneIndex(pane: ListDetailPane | undefined): number {
  return pane === "detail" ? 1 : 0;
}

function hasSelectedValue<Value>(
  options: ListDetailOptions<Value>,
): options is ListDetailBaseOptions<Value> & {
  readonly selectedValue: Value;
  readonly selectedIndex?: never;
} {
  return Object.prototype.hasOwnProperty.call(options, "selectedValue");
}

function initialSelectionTarget<Value>(
  options: ListDetailOptions<Value>,
): ListDetailSelectionTarget<Value> {
  if (hasSelectedValue(options)) return { kind: "value", value: options.selectedValue };
  if (options.selectedIndex !== undefined) return { kind: "index", index: options.selectedIndex };
  return { kind: "default" };
}

function disposeComponent(component: Component): void {
  component.dispose?.();
}

function pickerFor<Value>(
  options: ListDetailOptions<Value>,
  items: readonly ListDetailItem<Value>[],
  target: ListDetailSelectionTarget<Value>,
  id: string,
  onSelectionChange: (selection: ListDetailSelection<Value>) => void,
  isCurrent?: () => boolean,
): Picker<Value> {
  const common = {
    items,
    onSelect: (selection: ListDetailSelection<Value>): void => {
      if (isCurrent?.() === false) return;
      options.onSelect?.(selection);
    },
    onCancel: (): void => {
      if (isCurrent?.() === false) return;
      options.onCancel();
    },
    onSelectionChange,
    layout: {
      ...options.listLayout,
      regionIdPrefix: options.listLayout?.regionIdPrefix ?? `${id}-item`,
    },
    ...(options.listTitle === undefined ? {} : { title: options.listTitle }),
    ...(options.listEmptyState === undefined ? {} : { emptyState: options.listEmptyState }),
    ...(options.listLegend === undefined ? {} : { legend: options.listLegend }),
    ...(options.listTheme === undefined ? {} : { theme: options.listTheme }),
    ...(options.maxVisibleRows === undefined ? {} : { maxVisibleRows: options.maxVisibleRows }),
  };

  if (target.kind === "value") return new Picker({ ...common, selectedValue: target.value });
  if (target.kind === "index") return new Picker({ ...common, selectedIndex: target.index });
  return new Picker(common);
}

class ListPane<Value> implements Component {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;

  private readonly options: ListDetailOptions<Value>;
  private readonly id: string;
  private readonly onSelectionChange: (selection: ListDetailSelection<Value>) => void;
  private picker: Picker<Value>;
  private items: readonly ListDetailItem<Value>[];
  private selectedIdentity: { readonly value: Value } | undefined;
  private selectedIndex = 0;
  private pickerGeneration = 0;
  private disposed = false;

  constructor(
    options: ListDetailOptions<Value>,
    id: string,
    onSelectionChange: (selection: ListDetailSelection<Value>) => void,
  ) {
    this.options = options;
    this.id = id;
    this.onSelectionChange = onSelectionChange;
    this.items = [...options.items];
    this.picker = this.createPicker(initialSelectionTarget(options));
    this.captureSelection(this.picker.getSelection());

    const pointerPolicy = (): PointerPolicy => this.picker.inputLayer.pointerPolicy;
    const wantsKeyRelease = (): boolean => this.picker.inputLayer.wantsKeyRelease ?? false;
    const directPointer = (): boolean => this.picker.inputLayer.directPointer ?? false;
    const activeClaim = (): CancelClaim => this.picker.cancelClaim;
    this.inputLayer = {
      get pointerPolicy(): PointerPolicy {
        return pointerPolicy();
      },
      get wantsKeyRelease(): boolean {
        return wantsKeyRelease();
      },
      get directPointer(): boolean {
        return directPointer();
      },
      handleInput: (event): void => {
        if (!this.disposed) this.picker.inputLayer.handleInput(event);
      },
    };
    this.cancelClaim = {
      get rung() {
        const claim = activeClaim();
        return claim.isActive() ? claim.rung : "focused-layer";
      },
      isActive: (): boolean => !this.disposed && this.picker.cancelClaim.isActive(),
      settle: (gesture): void => {
        if (!this.disposed) this.picker.cancelClaim.settle(gesture);
      },
    };
  }

  getItems(): readonly ListDetailItem<Value>[] {
    return this.items;
  }

  getSelection(): ListDetailSelection<Value> | undefined {
    return this.picker.getSelection();
  }

  setItems(items: readonly ListDetailItem<Value>[]): ListDetailSelection<Value> | undefined {
    if (this.disposed) return this.getSelection();
    this.items = [...items];
    const selectedIdentity = this.selectedIdentity;
    const selectedIndex =
      selectedIdentity === undefined
        ? -1
        : this.items.findIndex((item) => Object.is(item.value, selectedIdentity.value));
    const target: ListDetailSelectionTarget<Value> =
      selectedIndex >= 0
        ? { kind: "index", index: selectedIndex }
        : {
            kind: "index",
            index: Math.min(this.selectedIndex, Math.max(0, this.items.length - 1)),
          };
    const previous = this.picker;
    const generation = ++this.pickerGeneration;
    this.picker = this.createPicker(target, generation);
    disposeComponent(previous);
    const selection = this.picker.getSelection();
    this.captureSelection(selection);
    return selection;
  }

  handleInput(data: string): void {
    if (!this.disposed) this.picker.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    return this.picker.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.picker.renderViewport(width, rows, context);
  }

  invalidate(): void {
    if (!this.disposed) this.picker.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeComponent(this.picker);
  }

  private createPicker(
    selection: ListDetailSelectionTarget<Value>,
    generation = this.pickerGeneration,
  ): Picker<Value> {
    return pickerFor(
      this.options,
      this.items,
      selection,
      this.id,
      (next): void => {
        if (this.disposed || generation !== this.pickerGeneration) return;
        this.captureSelection(next);
        this.onSelectionChange(next);
      },
      () => !this.disposed && generation === this.pickerGeneration,
    );
  }

  private captureSelection(selection: ListDetailSelection<Value> | undefined): void {
    if (selection === undefined) return;
    this.selectedIdentity = { value: selection.value };
    this.selectedIndex = selection.index;
  }
}

class DetailContent<Value> implements Component {
  private readonly renderer: ListDetailRenderer<Value>;
  private readonly emptyState: string;
  private selectionValue: ListDetailSelection<Value> | undefined;
  private focusedValue: boolean;
  private revision = 0;
  private cached:
    | { readonly columns: number; readonly revision: number; readonly lines: readonly string[] }
    | undefined;
  private disposed = false;

  constructor(
    renderer: ListDetailRenderer<Value>,
    emptyState: string,
    selection: ListDetailSelection<Value> | undefined,
    focused: boolean,
  ) {
    this.renderer = renderer;
    this.emptyState = emptyState;
    this.selectionValue = selection;
    this.focusedValue = focused;
  }

  setSelection(selection: ListDetailSelection<Value> | undefined): void {
    this.selectionValue = selection;
    this.invalidate();
  }

  setFocused(focused: boolean): void {
    if (focused === this.focusedValue) return;
    this.focusedValue = focused;
    this.invalidate();
  }

  render(width: number): string[] {
    return [...this.linesFor(width)];
  }

  renderViewport(width: number, rows: number): string[] {
    return this.linesFor(width).slice(0, rowCount(rows));
  }

  getContentRows(width: number): number {
    return this.linesFor(width).length;
  }

  invalidate(): void {
    this.revision += 1;
    this.cached = undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cached = undefined;
  }

  private linesFor(rawWidth: number): readonly string[] {
    const columns = dimension(rawWidth);
    if (this.cached?.columns === columns && this.cached.revision === this.revision) {
      return this.cached.lines;
    }
    const selection = this.selectionValue;
    const rendered =
      selection === undefined
        ? []
        : this.renderer(selection, { columns, focused: this.focusedValue });
    const source = rendered.length === 0 ? [this.emptyState] : rendered;
    const lines = source.map((line) => fitLine(line, columns));
    this.cached = { columns, revision: this.revision, lines };
    return lines;
  }
}

class DetailPane implements Component {
  readonly inputLayer: TuiInputLayer;
  private readonly id: string;
  private readonly frame: ScrollFrame;
  private disposed = false;

  constructor(
    id: string,
    content: Component,
    options: {
      readonly rows: number;
      readonly scrollbar?: ScrollbarMode | boolean;
      readonly scrollbarTheme?: ScrollViewTheme;
      readonly overflowHint?: ScrollFrameMessage;
    },
  ) {
    this.id = id;
    this.frame = new ScrollFrame({
      columns: 1,
      rows: options.rows,
      id: `${id}-detail-scroll`,
      child: content,
      childOwnership: "owned",
      ...(options.scrollbar === undefined ? {} : { scrollbar: options.scrollbar }),
      ...(options.scrollbarTheme === undefined ? {} : { scrollbarTheme: options.scrollbarTheme }),
      ...(options.overflowHint === undefined ? {} : { overflowHint: options.overflowHint }),
    });
    this.inputLayer = {
      pointerPolicy: "full",
      directPointer: true,
      handleInput: (event): void => this.frame.inputLayer.handleInput(event),
    };
  }

  get pointerPolicy(): PointerPolicy {
    return "full";
  }

  get scrollOffset(): number {
    return this.frame.scrollOffset;
  }

  get maxScrollOffset(): number {
    return this.frame.maxScrollOffset;
  }

  scrollToStart(): void {
    this.frame.scrollToStart();
  }

  handleInput(data: string): void {
    this.frame.handleInput(data);
  }

  render(width: number, context?: RenderContext): string[] {
    const lines = this.frame.render(width, context);
    this.publishRegion(context, width, lines.length);
    return lines;
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const lines = this.frame.renderViewport(width, rows, context);
    this.publishRegion(context, width, Math.min(rowCount(rows), lines.length));
    return lines;
  }

  invalidate(): void {
    this.frame.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frame.dispose();
  }

  private publishRegion(context: RenderContext | undefined, width: number, height: number): void {
    if (context === undefined || height === 0) return;
    context.publish({
      id: `${this.id}-detail`,
      column: 0,
      row: 0,
      width: dimension(width),
      height,
      wheelOnly: true,
      handlePointer: (intent): void => {
        if (intent.kind === "scroll") this.frame.scrollBy(intent.delta);
      },
    });
  }
}

/** Single-selection inspector with responsive list and scrollable detail panes. */
export class ListDetail<Value> implements Component {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;
  private readonly listPane: ListPane<Value>;
  private readonly detailContent: DetailContent<Value>;
  private readonly detailPane: DetailPane;
  private readonly layout: SplitPaneComponent;
  private readonly onCancel: () => void;
  private readonly onSelectionChange: ((selection: ListDetailSelection<Value>) => void) | undefined;
  private readonly resetDetailScrollOnSelection: boolean;
  private selectionValue: ListDetailSelection<Value> | undefined;
  private disposed = false;

  constructor(options: ListDetailOptions<Value>) {
    this.onCancel = options.onCancel;
    this.onSelectionChange = options.onSelectionChange;
    this.resetDetailScrollOnSelection = options.resetDetailScrollOnSelection ?? true;
    const id = options.id ?? DEFAULT_ID;
    let initialized = false;
    let pendingSelection: ListDetailSelection<Value> | undefined;
    this.listPane = new ListPane(options, id, (selection): void => {
      if (!initialized) {
        pendingSelection = selection;
        return;
      }
      this.changeSelection(selection);
    });
    this.selectionValue = pendingSelection ?? this.listPane.getSelection();
    const initialPane = paneIndex(options.activePane);
    this.detailContent = new DetailContent(
      options.renderDetail,
      options.detailEmptyState ?? "no details available",
      this.selectionValue,
      initialPane === 1,
    );
    this.detailPane = new DetailPane(id, this.detailContent, {
      rows: dimension(options.maxVisibleRows ?? DEFAULT_VISIBLE_ROWS),
      ...(options.detailScrollbar === undefined ? {} : { scrollbar: options.detailScrollbar }),
      ...(options.detailScrollbarTheme === undefined
        ? {}
        : { scrollbarTheme: options.detailScrollbarTheme }),
      ...(options.detailOverflowHint === undefined
        ? {}
        : { overflowHint: options.detailOverflowHint }),
    });
    this.layout = splitPane(
      [
        {
          component: this.listPane,
          ownership: "owned",
          size: options.listSize ?? { kind: "fraction", fraction: 2, minimum: 20 },
        },
        {
          component: this.detailPane,
          ownership: "owned",
          size: options.detailSize ?? { kind: "fraction", fraction: 3, minimum: 30 },
          onFocusChange: (focused): void => this.detailContent.setFocused(focused),
        },
      ],
      {
        breakpoint: dimension(options.breakpoint ?? LIST_DETAIL_BREAKPOINT, LIST_DETAIL_BREAKPOINT),
        gap: options.gap ?? 1,
        narrowMode: options.narrowMode ?? "stack",
        activePane: initialPane,
        onActivePaneChange: (active, previous): void =>
          options.onActivePaneChange?.(paneAt(active), paneAt(previous)),
      },
    );
    const layout = this.layout;
    this.inputLayer = {
      get pointerPolicy(): PointerPolicy {
        return layout.inputLayer.pointerPolicy;
      },
      get wantsKeyRelease(): boolean {
        return layout.inputLayer.wantsKeyRelease ?? false;
      },
      get directPointer(): boolean {
        return layout.inputLayer.directPointer ?? false;
      },
      handleInput: (event): void => this.handleTypedInput(event),
    };
    const activeClaim = (): CancelClaim => this.layout.cancelClaim;
    this.cancelClaim = {
      get rung() {
        const claim = activeClaim();
        return claim.isActive() ? claim.rung : "focused-layer";
      },
      isActive: (): boolean => !this.disposed,
      settle: (gesture): void => {
        if (this.disposed) return;
        const claim = this.layout.cancelClaim;
        if (claim.isActive()) claim.settle(gesture);
        else this.onCancel();
      },
    };
    initialized = true;
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  get activePane(): ListDetailPane {
    return paneAt(this.layout.activePaneIndex);
  }

  get detailScrollOffset(): number {
    return this.detailPane.scrollOffset;
  }

  get detailMaxScrollOffset(): number {
    return this.detailPane.maxScrollOffset;
  }

  getSelection(): ListDetailSelection<Value> | undefined {
    return this.selectionValue;
  }

  getItems(): readonly ListDetailItem<Value>[] {
    return this.listPane.getItems();
  }

  setItems(items: readonly ListDetailItem<Value>[]): void {
    if (this.disposed) return;
    const previous = this.selectionValue;
    const selection = this.listPane.setItems(items);
    this.selectionValue = selection;
    this.detailContent.setSelection(selection);
    const selectionChanged =
      previous === undefined
        ? selection !== undefined
        : selection === undefined || !Object.is(previous.value, selection.value);
    if (selectionChanged && this.resetDetailScrollOnSelection) this.detailPane.scrollToStart();
    this.layout.invalidate();
  }

  updateItems(
    update: (items: readonly ListDetailItem<Value>[]) => readonly ListDetailItem<Value>[],
  ): void {
    if (this.disposed) return;
    this.setItems(update(this.listPane.getItems()));
  }

  setActivePane(pane: ListDetailPane): boolean {
    return this.layout.setActivePane(paneIndex(pane));
  }

  focusNext(): ListDetailPane {
    return paneAt(this.layout.focusNext());
  }

  focusPrevious(): ListDetailPane {
    return paneAt(this.layout.focusPrevious());
  }

  layoutMode(width: number, rows?: number): SplitPaneLayoutMode {
    return this.layout.layoutMode(width, rows);
  }

  handleInput(data: string): void {
    this.handleTypedInput({ type: "key", data });
  }

  render(width: number, context?: RenderContext): string[] {
    return this.layout.render(width, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.layout.renderViewport(width, rows, context);
  }

  invalidate(): void {
    this.layout.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.layout.dispose();
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key" && this.activePane === "detail" && this.isCancelKey(event.data)) {
      this.onCancel();
      return;
    }
    this.layout.inputLayer.handleInput(event);
  }

  private isCancelKey(data: string): boolean {
    return data === "q" || getKeybindings().matches(data, "tui.select.cancel");
  }

  private changeSelection(selection: ListDetailSelection<Value>): void {
    this.selectionValue = selection;
    this.detailContent.setSelection(selection);
    if (this.resetDetailScrollOnSelection) this.detailPane.scrollToStart();
    this.onSelectionChange?.(selection);
  }
}
