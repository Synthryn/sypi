import {
  type CancelClaim,
  type Component,
  type PointerPolicy,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type TuiInputLayer,
  SelectList,
} from "@synthryn/sypi-tui";
import { getSelectListTheme } from "../../modes/interactive/theme/theme.ts";
import { clampLines } from "./width.ts";

const DEFAULT_MAX_VISIBLE_ROWS = 12;

export interface PickerItem<Value> {
  readonly value: Value;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export interface PickerSelection<Value> {
  readonly value: Value;
  readonly item: PickerItem<Value>;
  readonly index: number;
}

export interface PickerTheme extends SelectListTheme {
  readonly title?: (text: string) => string;
  readonly legend?: (text: string) => string;
  readonly emptyState?: (text: string) => string;
}

interface PickerBaseOptions<Value> {
  readonly items: readonly PickerItem<Value>[];
  readonly title?: string;
  readonly emptyState?: string;
  readonly theme?: PickerTheme;
  readonly layout?: SelectListLayoutOptions;
  readonly maxVisibleRows?: number;
  readonly legend?: string | false;
  readonly onSelect: (selection: PickerSelection<Value>) => void;
  readonly onCancel: () => void;
  readonly onSelectionChange?: (selection: PickerSelection<Value>) => void;
}

type PickerInitialSelection<Value> =
  | { readonly selectedValue: Value; readonly selectedIndex?: never }
  | { readonly selectedValue?: never; readonly selectedIndex: number }
  | { readonly selectedValue?: never; readonly selectedIndex?: never };

export type PickerOptions<Value> = PickerBaseOptions<Value> & PickerInitialSelection<Value>;

function normalizedDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function normalizedRows(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value) ? fallback : Math.max(1, Math.floor(value));
}

function normalizedGap(value: number | undefined): number {
  return value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.floor(value));
}

function defaultLegend(width: number, empty: boolean): string {
  if (empty) return width >= 12 ? "q/esc cancel" : "esc";
  if (width >= 54) return "↑↓/wheel move · enter/click select · q/esc cancel";
  if (width >= 32) return "↑↓/wheel · enter/click · q/esc";
  if (width >= 20) return "↑↓ wheel ↵ click esc";
  return "↑↓ ↵ esc";
}

export class Picker<Value> implements Component {
  readonly cancelClaim: CancelClaim;
  readonly inputLayer: TuiInputLayer;

  private readonly items: readonly PickerItem<Value>[];
  private readonly selections: ReadonlyMap<string, PickerSelection<Value>>;
  private readonly list: SelectList;
  private readonly theme: PickerTheme;
  private readonly title: string | undefined;
  private readonly emptyState: string;
  private readonly legend: string | false | undefined;
  private readonly maxVisibleRows: number;
  private readonly itemGap: number;

  constructor(options: PickerOptions<Value>) {
    this.items = [...options.items];
    this.theme = options.theme ?? getSelectListTheme();
    this.title = options.title;
    this.emptyState = options.emptyState ?? "no options available";
    this.legend = options.legend;
    this.maxVisibleRows = normalizedRows(options.maxVisibleRows, DEFAULT_MAX_VISIBLE_ROWS);
    this.itemGap = normalizedGap(options.layout?.itemGap);

    const selections = new Map<string, PickerSelection<Value>>();
    const listItems: SelectItem[] = this.items.map((item, index) => {
      const key = String(index);
      selections.set(key, { value: item.value, item, index });
      return {
        value: key,
        label: item.label,
        ...(item.description === undefined ? {} : { description: item.description }),
        ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
      };
    });
    this.selections = selections;

    const layout: SelectListLayoutOptions = {
      ...options.layout,
      regionIdPrefix: options.layout?.regionIdPrefix ?? "picker-item",
    };
    this.list = new SelectList(listItems, this.maxVisibleRows, this.theme, layout);
    this.list.onSelect = (item): void => {
      const selection = this.selectionFor(item);
      if (selection !== undefined) options.onSelect(selection);
    };
    this.list.onCancel = options.onCancel;
    if (options.onSelectionChange !== undefined) {
      this.list.onSelectionChange = (item): void => {
        const selection = this.selectionFor(item);
        if (selection !== undefined) options.onSelectionChange?.(selection);
      };
    }

    const initialIndex = this.initialIndex(options);
    if (initialIndex >= 0) this.list.setSelectedIndex(initialIndex);

    this.cancelClaim = this.list.cancelClaim;
    this.inputLayer = this.list.inputLayer;
  }

  get pointerPolicy(): PointerPolicy {
    return this.inputLayer.pointerPolicy;
  }

  getSelection(): PickerSelection<Value> | undefined {
    const selected = this.list.getSelectedItem();
    return selected === null ? undefined : this.selectionFor(selected);
  }

  handleInput(data: string): void {
    this.list.handleInput(data);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, normalizedDimension(rows), context);
  }

  private initialIndex(options: PickerOptions<Value>): number {
    if ("selectedValue" in options) {
      return this.items.findIndex((item) => Object.is(item.value, options.selectedValue));
    }
    const selectedIndex = options.selectedIndex;
    if (selectedIndex !== undefined && Number.isFinite(selectedIndex)) {
      return Math.floor(selectedIndex);
    }
    return 0;
  }

  private selectionFor(item: SelectItem): PickerSelection<Value> | undefined {
    return this.selections.get(item.value);
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const columns = normalizedDimension(width);
    const showTitle =
      this.title !== undefined && this.title !== "" && (rows === undefined || rows >= 3);
    const showLegend = this.legend !== false && (rows === undefined || rows >= 2);
    const chromeRows = Number(showTitle) + Number(showLegend);
    const bodyRows = Math.min(
      this.maxVisibleRows,
      rows === undefined ? this.maxVisibleRows : Math.max(1, rows - chromeRows),
    );
    const bodyContext = showTitle ? context?.offset(1) : context;
    const body = this.renderBody(columns, bodyRows, bodyContext);
    const lines = [
      ...(showTitle ? [this.renderTitle()] : []),
      ...body,
      ...(showLegend ? [this.renderLegend(columns)] : []),
    ];
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), columns);
  }

  private renderBody(width: number, rows: number, context?: RenderContext): string[] {
    if (this.items.length === 0) {
      const empty = this.theme.emptyState?.(this.emptyState) ?? this.theme.noMatch(this.emptyState);
      return [empty];
    }

    const allItemRows = this.items.length + Math.max(0, this.items.length - 1) * this.itemGap;
    const visibleRows = this.itemGap === 0 && allItemRows > rows ? Math.max(1, rows - 1) : rows;
    this.list.setMaxVisible(visibleRows);
    return this.list.render(width, context).slice(0, rows);
  }

  private renderTitle(): string {
    if (this.title === undefined) return "";
    return this.theme.title?.(this.title) ?? this.title;
  }

  private renderLegend(width: number): string {
    const text =
      typeof this.legend === "string" ? this.legend : defaultLegend(width, this.items.length === 0);
    return this.theme.legend?.(text) ?? this.theme.scrollInfo(text);
  }
}
