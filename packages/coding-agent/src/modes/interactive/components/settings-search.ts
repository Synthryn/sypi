import {
  fuzzyFilter,
  type RenderContext,
  type SettingItem,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { SearchablePicker, type PickerSelection } from "../../../core/tui/index.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { formatSettingValue } from "./settings-selector-presentation.ts";

interface SearchEntry {
  readonly item: SettingItem;
  readonly categoryLabel: string;
}

export interface SettingsSearchOptions {
  readonly items: readonly SettingItem[];
  readonly categoryLabel: (id: string) => string;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
}

/** In-board full-catalog search. It only navigates; Enter never changes a value. */
export class SettingsSearchComponent {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly options: SettingsSearchOptions;
  private readonly entries: readonly SearchEntry[];
  private results: readonly SearchEntry[];
  private picker: SearchablePicker<string>;
  private maxRows = 12;

  constructor(options: SettingsSearchOptions) {
    this.options = options;
    this.entries = options.items.map((item) => ({
      item,
      categoryLabel: options.categoryLabel(item.id),
    }));
    this.results = this.entries;
    this.picker = this.makePicker("", undefined);
  }

  setMaxVisible(rows: number): void {
    const next = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 12;
    if (next === this.maxRows) return;
    this.maxRows = next;
    this.replacePicker(this.picker.getQuery(), this.picker.getSelection()?.value);
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const rowBudget = this.maxRows;
    const query = this.picker.getQuery();
    const lines: string[] = [];
    if (rowBudget >= 6) {
      lines.push(
        theme.fg("muted", truncateToWidth("type a setting, category, or keyword", safeWidth, "…")),
      );
    }
    const afterInput: string[] = [];
    if (rowBudget >= 3) afterInput.push(theme.fg("borderAccent", "─".repeat(safeWidth)));
    if (rowBudget >= 5) {
      const summary =
        query === ""
          ? `${this.results.length} settings`
          : `${this.results.length} match${this.results.length === 1 ? "" : "es"} for "${query}"`;
      afterInput.push(theme.fg("dim", truncateToWidth(summary, safeWidth, "…")));
    }
    const resultRows = Math.max(0, rowBudget - lines.length - 1 - afterInput.length);
    const pickerContext = context?.offset(lines.length + afterInput.length, 0);
    const pickerLines = this.picker.renderViewport(safeWidth, 1 + resultRows, pickerContext);
    const input = pickerLines[0] ?? "> ";
    lines.push(theme.fg("text", truncateToWidth(input, safeWidth, "")), ...afterInput);
    if (resultRows === 0) return lines.slice(0, rowBudget);

    const body = pickerLines.slice(1, 1 + resultRows);
    if (this.results.length === 0 && body.length < resultRows) {
      body.push(theme.fg("dim", truncateToWidth("backspace edit · esc close", safeWidth, "…")));
    }
    return [...lines, ...body].slice(0, rowBudget);
  }

  handleInput(data: string): void {
    const before = this.picker.getQuery();
    const selected = this.picker.getSelection()?.value;
    this.picker.handleInput(data);
    const query = this.picker.getQuery();
    if (before !== query) this.refreshResults(query, selected);
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    this.picker.inputLayer.handleInput(event);
  }

  private makePicker(query: string, selected: string | undefined): SearchablePicker<string> {
    const items = this.results.map((entry) => ({
      value: entry.item.id,
      label: entry.item.label,
      description: `${entry.categoryLabel} · current ${formatSettingValue(entry.item)}${
        entry.item.description === undefined ? "" : ` · ${entry.item.description}`
      }`,
    }));
    const common = {
      items,
      theme: { ...getSelectListTheme(), match: (text: string): string => text },
      initialQuery: query,
      maxVisibleRows: this.maxRows,
      legend: false as const,
      emptyState: `no settings match "${query}"`,
      searchText: (): string => query,
      onSelect: (selection: PickerSelection<string>): void =>
        this.options.onSelect(selection.value),
      onCancel: this.options.onClose,
      layout: {
        minPrimaryColumnWidth: 18,
        maxPrimaryColumnWidth: 34,
        regionIdPrefix: "settings-search-result",
      },
    };
    return selected !== undefined && items.some((item) => item.value === selected)
      ? new SearchablePicker({ ...common, selectedValue: selected })
      : new SearchablePicker({ ...common, selectedIndex: 0 });
  }

  private refreshResults(query: string, selected: string | undefined): void {
    this.results = fuzzyFilter(
      [...this.entries],
      query,
      (entry) =>
        `${entry.item.label} ${entry.item.id} ${entry.item.group ?? ""} ${entry.categoryLabel} ${entry.item.searchTerms ?? ""} ${entry.item.description ?? ""}`,
    );
    this.replacePicker(query, selected);
  }

  private replacePicker(query: string, selected: string | undefined): void {
    const previous = this.picker;
    this.picker = this.makePicker(query, selected);
    previous.dispose();
  }

  getSelectedSetting(): SettingItem | undefined {
    const selected = this.picker.getSelection();
    if (selected === undefined) return undefined;
    return this.results.find((entry) => entry.item.id === selected.value)?.item;
  }
}
