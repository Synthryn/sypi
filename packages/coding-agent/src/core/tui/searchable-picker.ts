import {
  type CancelClaim,
  type Component,
  getKeybindings,
  Input,
  type PointerPolicy,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import { getSelectListTheme } from "../../modes/interactive/theme/theme.ts";
import {
  Picker,
  type PickerItem,
  type PickerOptions,
  type PickerSelection,
  type PickerTheme,
} from "./picker.ts";
import { clampLines } from "./width.ts";

interface SearchMatch<Value> {
  readonly item: PickerItem<Value>;
  readonly sourceIndex: number;
}

export interface SearchablePickerTheme extends PickerTheme {
  readonly match?: (text: string) => string;
}

export type SearchablePickerOptions<Value> = PickerOptions<Value> & {
  readonly initialQuery?: string;
  readonly noMatches?: string;
  readonly searchText?: (item: PickerItem<Value>, index: number) => string;
  readonly matchesQuery?: (item: PickerItem<Value>, query: string, sourceIndex: number) => boolean;
  readonly theme?: SearchablePickerTheme;
};

function normalizedDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function searchableText<Value>(item: PickerItem<Value>): string {
  return item.description === undefined ? item.label : `${item.label}\n${item.description}`;
}

function sanitizeQuery(query: string): string {
  let sanitized = "";
  for (const character of query) {
    if (character === "\t") {
      sanitized += "    ";
      continue;
    }
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127 || (code >= 128 && code <= 159)) continue;
    sanitized += character;
  }
  return sanitized;
}

function disposeComponent(component: Component): void {
  component.dispose?.();
}

/** A typed picker with live query editing and value-preserving filtering. */
export class SearchablePicker<Value> implements Component {
  readonly inputLayer: TuiInputLayer;

  private readonly options: SearchablePickerOptions<Value>;
  private items: readonly PickerItem<Value>[];
  private readonly theme: SearchablePickerTheme;
  private input: Input;
  private picker: Picker<SearchMatch<Value>>;
  private selectedSourceIndex: number;
  private selectedIdentity: { readonly value: Value } | undefined;
  private pickerGeneration = 0;
  private disposed = false;

  constructor(options: SearchablePickerOptions<Value>) {
    this.options = options;
    this.items = [...options.items];
    this.theme = options.theme ?? getSelectListTheme();
    this.selectedSourceIndex = this.initialSourceIndex(options);
    const selectedItem = this.items[this.selectedSourceIndex];
    this.selectedIdentity = selectedItem === undefined ? undefined : { value: selectedItem.value };
    this.input = this.createInput(options.initialQuery ?? "");
    this.picker = this.createPicker();

    this.inputLayer = {
      pointerPolicy: this.picker.inputLayer.pointerPolicy,
      ...(this.picker.inputLayer.wantsKeyRelease === undefined
        ? {}
        : { wantsKeyRelease: this.picker.inputLayer.wantsKeyRelease }),
      handleInput: (event): void => this.handleTypedInput(event),
    };
  }

  get cancelClaim(): CancelClaim {
    return this.picker.cancelClaim;
  }

  get pointerPolicy(): PointerPolicy {
    return this.picker.pointerPolicy;
  }

  getQuery(): string {
    return this.input.getValue();
  }

  getSelection(): PickerSelection<Value> | undefined {
    const selection = this.picker.getSelection();
    return selection === undefined ? undefined : this.sourceSelection(selection);
  }

  getItems(): readonly PickerItem<Value>[] {
    return this.items;
  }

  setItems(items: readonly PickerItem<Value>[]): void {
    if (this.disposed) return;
    this.items = [...items];
    const selectedIdentity = this.selectedIdentity;
    const selectedIndex =
      selectedIdentity === undefined
        ? -1
        : this.items.findIndex((item) => Object.is(item.value, selectedIdentity.value));
    if (selectedIndex >= 0) {
      this.selectedSourceIndex = selectedIndex;
    } else if (this.items.length > 0) {
      this.selectedSourceIndex = Math.min(this.selectedSourceIndex, this.items.length - 1);
    } else {
      this.selectedSourceIndex = 0;
    }
    this.rebuildPicker();
  }

  setQuery(query: string): void {
    if (this.disposed) return;
    const next = sanitizeQuery(query);
    if (next === this.getQuery()) return;
    const previousInput = this.input;
    this.input = this.createInput(next);
    disposeComponent(previousInput);
    this.rebuildPicker();
  }

  handleInput(data: string): void {
    this.handleKey(data);
  }

  invalidate(): void {
    this.input.invalidate();
    this.picker.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    disposeComponent(this.input);
    disposeComponent(this.picker);
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, undefined, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, normalizedDimension(rows), context);
  }

  private createInput(query: string): Input {
    const input = new Input();
    input.focused = true;
    const sanitized = sanitizeQuery(query);
    if (sanitized !== "") input.handleInput(sanitized);
    return input;
  }

  private initialSourceIndex(options: SearchablePickerOptions<Value>): number {
    if ("selectedValue" in options) {
      const index = this.items.findIndex((item) => Object.is(item.value, options.selectedValue));
      return index < 0 ? 0 : index;
    }
    if (options.selectedIndex !== undefined && Number.isFinite(options.selectedIndex)) {
      return Math.max(0, Math.floor(options.selectedIndex));
    }
    return 0;
  }

  private createPicker(generation = this.pickerGeneration): Picker<SearchMatch<Value>> {
    const matches = this.filteredMatches();
    const pickerItems = matches.map((match) => this.pickerItem(match));
    const selectedValue = matches.find((match) => match.sourceIndex === this.selectedSourceIndex);
    const common = {
      items: pickerItems,
      theme: this.theme,
      legend: false as const,
      emptyState: this.emptyState(),
      onSelect: (selection: PickerSelection<SearchMatch<Value>>): void => {
        if (this.disposed || generation !== this.pickerGeneration) return;
        const source = this.sourceSelection(selection);
        this.selectedSourceIndex = source.index;
        this.selectedIdentity = { value: source.value };
        this.options.onSelect(source);
      },
      onCancel: (): void => {
        if (this.disposed || generation !== this.pickerGeneration) return;
        this.options.onCancel();
      },
      onSelectionChange: (selection: PickerSelection<SearchMatch<Value>>): void => {
        if (this.disposed || generation !== this.pickerGeneration) return;
        const source = this.sourceSelection(selection);
        this.selectedSourceIndex = source.index;
        this.selectedIdentity = { value: source.value };
        this.options.onSelectionChange?.(source);
      },
      ...(this.options.title === undefined ? {} : { title: this.options.title }),
      ...(this.options.layout === undefined ? {} : { layout: this.options.layout }),
      ...(this.options.maxVisibleRows === undefined
        ? {}
        : { maxVisibleRows: this.options.maxVisibleRows }),
    };
    const picker =
      selectedValue === undefined
        ? new Picker<SearchMatch<Value>>({ ...common, selectedIndex: 0 })
        : new Picker<SearchMatch<Value>>({ ...common, selectedValue });
    const selection = picker.getSelection();
    if (selection !== undefined) {
      this.selectedSourceIndex = selection.value.sourceIndex;
      this.selectedIdentity = { value: selection.value.item.value };
    }
    return picker;
  }

  private filteredMatches(): readonly SearchMatch<Value>[] {
    const query = this.getQuery();
    const needle = query.trim().toLowerCase();
    return this.items.flatMap((item, sourceIndex) => {
      if (this.options.matchesQuery !== undefined) {
        return this.options.matchesQuery(item, query, sourceIndex) ? [{ item, sourceIndex }] : [];
      }
      if (needle === "") return [{ item, sourceIndex }];
      const haystack = (this.options.searchText ?? searchableText)(item, sourceIndex).toLowerCase();
      return haystack.includes(needle) ? [{ item, sourceIndex }] : [];
    });
  }

  private pickerItem(match: SearchMatch<Value>): PickerItem<SearchMatch<Value>> {
    return {
      value: match,
      label: this.highlight(match.item.label),
      ...(match.item.description === undefined
        ? {}
        : { description: this.highlight(match.item.description) }),
      ...(match.item.disabled === undefined ? {} : { disabled: match.item.disabled }),
    };
  }

  private highlight(text: string): string {
    const needle = this.getQuery().trim();
    if (needle === "") return text;
    const index = text.toLowerCase().indexOf(needle.toLowerCase());
    if (index < 0) return text;
    const paint = this.theme.match ?? this.theme.title ?? this.theme.selectedPrefix;
    return `${text.slice(0, index)}${paint(text.slice(index, index + needle.length))}${text.slice(index + needle.length)}`;
  }

  private emptyState(): string {
    if (this.items.length === 0) return this.options.emptyState ?? "no options available";
    return this.options.noMatches ?? "no matches";
  }

  private sourceSelection(selection: PickerSelection<SearchMatch<Value>>): PickerSelection<Value> {
    const match = selection.value;
    return { value: match.item.value, item: match.item, index: match.sourceIndex };
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (this.disposed) return;
    if (event.type === "pointer") {
      this.picker.inputLayer.handleInput(event);
      return;
    }
    this.handleKey(event.data);
  }

  private handleKey(data: string): void {
    if (this.disposed) return;
    const keybindings = getKeybindings();
    if (
      keybindings.matches(data, "tui.select.up") ||
      keybindings.matches(data, "tui.select.down") ||
      keybindings.matches(data, "tui.select.pageUp") ||
      keybindings.matches(data, "tui.select.pageDown") ||
      keybindings.matches(data, "tui.select.confirm") ||
      keybindings.matches(data, "tui.select.cancel") ||
      data === "\n"
    ) {
      this.picker.inputLayer.handleInput({ type: "key", data });
      return;
    }

    const previous = this.getQuery();
    this.input.handleInput(data);
    if (this.getQuery() !== previous) this.rebuildPicker();
  }

  private rebuildPicker(): void {
    const previousPicker = this.picker;
    const generation = ++this.pickerGeneration;
    this.picker = this.createPicker(generation);
    disposeComponent(previousPicker);
  }

  private renderRows(width: number, rows: number | undefined, context?: RenderContext): string[] {
    const columns = normalizedDimension(width);
    const inputLines = this.input.render(columns);
    if (rows === 1) return clampLines(inputLines, columns);

    const showLegend = this.options.legend !== false && (rows === undefined || rows >= 3);
    const bodyRows =
      rows === undefined ? undefined : Math.max(1, rows - inputLines.length - Number(showLegend));
    const bodyContext = context?.offset(inputLines.length);
    const body =
      bodyRows === undefined
        ? this.picker.render(columns, bodyContext)
        : this.picker.renderViewport(columns, bodyRows, bodyContext);
    const lines = [...inputLines, ...body, ...(showLegend ? [this.renderLegend(columns)] : [])];
    return clampLines(rows === undefined ? lines : lines.slice(0, rows), columns);
  }

  private renderLegend(width: number): string {
    const text =
      typeof this.options.legend === "string" ? this.options.legend : this.defaultLegend(width);
    return this.theme.legend?.(text) ?? this.theme.scrollInfo(text);
  }

  private defaultLegend(width: number): string {
    if (this.items.length === 0) return width >= 20 ? "esc cancel" : "esc";
    if (this.filteredMatches().length === 0) {
      return width >= 32 ? "type filter · esc cancel" : "type filter · esc";
    }
    if (width >= 54) return "type filter · ↑↓/wheel · enter/click · esc cancel";
    if (width >= 32) return "type · ↑↓/wheel · ↵/click · esc";
    if (width >= 20) return "↑↓/whl ↵/clk esc";
    return "↑↓ ↵ esc";
  }
}
