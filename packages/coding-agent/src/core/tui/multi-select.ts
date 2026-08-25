import {
  type CancelClaim,
  type Component,
  getKeybindings,
  type PointerPolicy,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  SelectList,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { getSelectListTheme } from "../../modes/interactive/theme/theme.ts";
import { clampLines, visibleWidth } from "./width.ts";

const DEFAULT_MAX_VISIBLE_ROWS = 12;

export interface MultiSelectItem<Value> {
  readonly value: Value;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly detail?: MultiSelectDetail<Value>;
}

export interface MultiSelectSelection<Value> {
  readonly value: Value;
  readonly item: MultiSelectItem<Value>;
  readonly index: number;
}

export interface MultiSelectState<Value> {
  readonly highlighted: MultiSelectSelection<Value> | undefined;
  readonly selected: readonly MultiSelectSelection<Value>[];
}

export interface MultiSelectSubmission<Value> extends MultiSelectState<Value> {
  readonly values: readonly Value[];
}

export type MultiSelectDetail<Value> = (
  selection: MultiSelectSelection<Value>,
  width: number,
) => readonly string[];

export type MultiSelectLegend<Value> =
  | string
  | readonly string[]
  | ((state: MultiSelectState<Value>, width: number) => string | readonly string[]);

export interface MultiSelectTheme extends SelectListTheme {
  readonly title?: (text: string) => string;
  readonly legend?: (text: string) => string;
  readonly emptyState?: (text: string) => string;
  readonly action?: (text: string) => string;
}

export interface MultiSelectActionRow<Value> {
  readonly label: string | ((state: MultiSelectState<Value>) => string);
  readonly regionId: string;
}

export interface MultiSelectAction<Value> {
  readonly keys: readonly string[];
  readonly run: (state: MultiSelectState<Value>) => void;
}

export interface MultiSelectOptions<Value> {
  readonly items: readonly MultiSelectItem<Value>[];
  readonly initialSelectedValues?: readonly Value[];
  readonly selectedIndex?: number;
  readonly title?: string;
  readonly emptyState?: string;
  readonly theme?: MultiSelectTheme;
  readonly layout?: SelectListLayoutOptions;
  readonly maxVisibleRows?: number;
  readonly legend?: MultiSelectLegend<Value> | false;
  readonly detailRegionId?: string;
  readonly rowActivation?: "toggle" | "submit";
  readonly selectAllKeys?: readonly string[] | false;
  readonly selectAllAction?: MultiSelectActionRow<Value>;
  readonly allowEmptySubmit?: boolean;
  readonly submitAction?: MultiSelectActionRow<Value>;
  readonly actions?: readonly MultiSelectAction<Value>[];
  readonly onSubmit: (submission: MultiSelectSubmission<Value>) => void;
  readonly onCancel: () => void;
  readonly onSelectionChange?: (state: MultiSelectState<Value>) => void;
}

function normalizedDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function normalizedRows(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value)
    ? DEFAULT_MAX_VISIBLE_ROWS
    : Math.max(1, Math.floor(value));
}

function includesValue<Value>(values: readonly Value[], value: Value): boolean {
  return values.some((candidate) => Object.is(candidate, value));
}

/** Typed multi-selection with shared list navigation, bulk actions, and detail drill-in. */
export class MultiSelect<Value> implements Component {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;

  private readonly options: MultiSelectOptions<Value>;
  private readonly items: readonly MultiSelectItem<Value>[];
  private readonly theme: MultiSelectTheme;
  private readonly selections: ReadonlyMap<string, MultiSelectSelection<Value>>;
  private readonly selectedIndices = new Set<number>();
  private list: SelectList;
  private highlightedIndex: number;
  private detailIndex: number | undefined;

  constructor(options: MultiSelectOptions<Value>) {
    this.options = options;
    this.items = [...options.items];
    this.theme = options.theme ?? getSelectListTheme();
    this.highlightedIndex = this.initialIndex(options.selectedIndex);

    const selections = new Map<string, MultiSelectSelection<Value>>();
    for (const [index, item] of this.items.entries()) {
      selections.set(String(index), { value: item.value, item, index });
      if (
        item.disabled !== true &&
        includesValue(options.initialSelectedValues ?? [], item.value)
      ) {
        this.selectedIndices.add(index);
      }
    }
    this.selections = selections;
    this.list = this.createList();

    this.cancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: () => this.dismiss(),
    };
    const pointerPolicy = (): PointerPolicy => this.pointerPolicy;
    this.inputLayer = {
      get pointerPolicy(): PointerPolicy {
        return pointerPolicy();
      },
      handleInput: (event): void => this.handleTypedInput(event),
    };
  }

  get pointerPolicy(): PointerPolicy {
    return this.detailIndex === undefined ? "full" : "click-only";
  }

  getState(): MultiSelectState<Value> {
    return {
      highlighted: this.selectionAt(this.highlightedIndex),
      selected: this.items.flatMap((_item, index) => {
        const selection = this.selectionAt(index);
        return this.selectedIndices.has(index) && selection !== undefined ? [selection] : [];
      }),
    };
  }

  getSelectedValues(): readonly Value[] {
    return this.getState().selected.map((selection) => selection.value);
  }

  getSelectedCount(): number {
    return this.selectedIndices.size;
  }

  handleInput(data: string): void {
    if (this.detailIndex !== undefined) {
      if (this.isConfirm(data) || this.isCancel(data)) this.closeDetail();
      return;
    }

    const action = this.options.actions?.find((candidate) => candidate.keys.includes(data));
    if (action !== undefined) {
      action.run(this.getState());
      return;
    }
    if (data === " ") {
      this.toggleHighlighted();
      return;
    }
    const selectAllKeys =
      this.options.selectAllKeys === false ? [] : (this.options.selectAllKeys ?? ["a"]);
    if (selectAllKeys.includes(data)) {
      this.toggleAll();
      return;
    }
    if (this.isConfirm(data)) {
      this.submitOrDetail();
      return;
    }
    if (this.isCancel(data)) {
      this.options.onCancel();
      return;
    }
    this.list.handleInput(data);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const columns = normalizedDimension(width);
    const detail = this.detailSelection();
    if (detail !== undefined && detail.item.detail !== undefined) {
      const lines = clampLines([...detail.item.detail(detail, columns)], columns);
      context?.publish({
        id: this.options.detailRegionId ?? "multi-select-detail",
        column: 0,
        row: 0,
        width: columns,
        height: Math.max(1, lines.length),
        clickOnly: true,
        handlePointer: (intent) => {
          if (intent.kind === "activate" || intent.kind === "dismiss") this.closeDetail();
        },
      });
      return lines;
    }

    const title = this.renderTitle();
    const bodyContext = title.length === 0 ? context : context?.offset(title.length);
    const body = this.renderBody(columns, bodyContext);
    const legend = this.renderLegend(columns);
    const actions = this.renderActionRows(
      columns,
      context,
      title.length + body.length + legend.length,
    );
    return clampLines([...title, ...body, ...legend, ...actions], columns);
  }

  private createList(): SelectList {
    const list = new SelectList(
      this.items.map((item, index) => this.listItem(item, index)),
      normalizedRows(this.options.maxVisibleRows),
      this.theme,
      this.options.layout ?? {},
    );
    list.setSelectedIndex(this.highlightedIndex);
    list.onSelectionChange = (item): void => {
      const selection = this.selectionFor(item);
      if (selection === undefined) return;
      this.highlightedIndex = selection.index;
      this.options.onSelectionChange?.(this.getState());
    };
    list.onSelect = (item): void => {
      const selection = this.selectionFor(item);
      if (selection === undefined) return;
      this.highlightedIndex = selection.index;
      if ((this.options.rowActivation ?? "toggle") === "toggle") this.toggle(selection.index);
      else this.submitOrDetail();
    };
    list.onCancel = this.options.onCancel;
    return list;
  }

  private listItem(item: MultiSelectItem<Value>, index: number): SelectItem {
    return {
      value: String(index),
      label: `${this.selectedIndices.has(index) ? "[x]" : "[ ]"} ${item.label}`,
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
    };
  }

  private initialIndex(selectedIndex: number | undefined): number {
    if (selectedIndex === undefined || !Number.isFinite(selectedIndex)) return 0;
    return Math.max(0, Math.min(Math.floor(selectedIndex), Math.max(0, this.items.length - 1)));
  }

  private selectionFor(item: SelectItem): MultiSelectSelection<Value> | undefined {
    return this.selections.get(item.value);
  }

  private selectionAt(index: number): MultiSelectSelection<Value> | undefined {
    return this.selections.get(String(index));
  }

  private detailSelection(): MultiSelectSelection<Value> | undefined {
    return this.detailIndex === undefined ? undefined : this.selectionAt(this.detailIndex);
  }

  private toggleHighlighted(): void {
    this.toggle(this.highlightedIndex);
  }

  private toggle(index: number): void {
    const item = this.items[index];
    if (item === undefined || item.disabled === true) return;
    if (this.selectedIndices.has(index)) this.selectedIndices.delete(index);
    else this.selectedIndices.add(index);
    this.rebuildList();
    this.options.onSelectionChange?.(this.getState());
  }

  private toggleAll(): void {
    const selectable = this.items.flatMap((item, index) => (item.disabled === true ? [] : [index]));
    if (selectable.length === 0) return;
    const allSelected = selectable.every((index) => this.selectedIndices.has(index));
    this.selectedIndices.clear();
    if (!allSelected) for (const index of selectable) this.selectedIndices.add(index);
    this.rebuildList();
    this.options.onSelectionChange?.(this.getState());
  }

  private rebuildList(): void {
    this.list = this.createList();
    this.list.invalidate();
  }

  private submitOrDetail(): void {
    const state = this.getState();
    if (state.selected.length > 0 || this.options.allowEmptySubmit === true) {
      this.options.onSubmit({
        ...state,
        values: state.selected.map((selection) => selection.value),
      });
      return;
    }
    const highlighted = state.highlighted;
    if (highlighted?.item.detail !== undefined) {
      this.detailIndex = highlighted.index;
      this.list.invalidate();
    }
  }

  private dismiss(): void {
    if (this.detailIndex !== undefined) this.closeDetail();
    else this.options.onCancel();
  }

  private closeDetail(): void {
    this.detailIndex = undefined;
    this.list.invalidate();
  }

  private isConfirm(data: string): boolean {
    return data === "\n" || getKeybindings().matches(data, "tui.select.confirm");
  }

  private isCancel(data: string): boolean {
    return data === "q" || getKeybindings().matches(data, "tui.select.cancel");
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
    else if (this.detailIndex === undefined) this.list.inputLayer.handleInput(event);
  }

  private renderTitle(): string[] {
    const title = this.options.title;
    if (title === undefined || title === "") return [];
    return [this.theme.title?.(title) ?? title];
  }

  private renderBody(width: number, context?: RenderContext): string[] {
    if (this.items.length > 0) return this.list.render(width, context);
    const emptyState = this.options.emptyState ?? "no options available";
    return [this.theme.emptyState?.(emptyState) ?? this.theme.noMatch(emptyState)];
  }

  private renderLegend(width: number): string[] {
    const option = this.options.legend;
    if (option === false) return [];
    const rendered =
      typeof option === "function"
        ? option(this.getState(), width)
        : (option ?? this.defaultLegend(width));
    const lines = typeof rendered === "string" ? [rendered] : [...rendered];
    return lines.map((line) => this.theme.legend?.(line) ?? this.theme.scrollInfo(line));
  }

  private defaultLegend(width: number): string {
    if (this.items.length === 0) return width >= 12 ? "q/esc cancel" : "esc";
    const count = this.selectedIndices.size;
    if (width >= 62) {
      const activation =
        (this.options.rowActivation ?? "toggle") === "toggle"
          ? "click toggle · enter submit"
          : "click/enter submit/detail";
      return `${count} selected · ↑↓/wheel · space toggle · a all · ${activation} · q/esc`;
    }
    if (width >= 32) return `${count} selected · ↑↓/wheel · space · a all · enter · esc`;
    if (width >= 20) return `${count} selected · ↑↓ spc a ↵ esc`;
    return `${count} sel · ↑↓ ↵ esc`;
  }

  private renderActionRows(
    width: number,
    context: RenderContext | undefined,
    row: number,
  ): string[] {
    const state = this.getState();
    const actions = [
      ...(this.options.selectAllAction === undefined
        ? []
        : [
            {
              action: this.options.selectAllAction,
              activate: (): void => this.toggleAll(),
            },
          ]),
      ...(this.options.submitAction === undefined
        ? []
        : [
            {
              action: this.options.submitAction,
              activate: (): void => this.submitOrDetail(),
            },
          ]),
    ];
    return actions.map(({ action, activate }, index) => {
      const label = typeof action.label === "function" ? action.label(state) : action.label;
      const rendered = this.theme.action?.(label) ?? label;
      context?.publish({
        id: action.regionId,
        column: 0,
        row: row + index,
        width: Math.max(1, Math.min(width, visibleWidth(rendered))),
        height: 1,
        clickOnly: true,
        handlePointer: (intent) => {
          if (intent.kind === "activate") activate();
          else if (intent.kind === "dismiss") this.options.onCancel();
        },
      });
      return rendered;
    });
  }
}
