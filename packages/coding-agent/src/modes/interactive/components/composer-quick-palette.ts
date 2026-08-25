import {
  type Component,
  fuzzyFilter,
  type RenderContext,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { SearchablePicker } from "../../../core/tui/searchable-picker.ts";
import { theme } from "../theme/theme.ts";

export interface ComposerQuickPaletteItem {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly searchText?: string;
}

export interface ComposerQuickPaletteOptions {
  readonly items: readonly ComposerQuickPaletteItem[];
  readonly prompt: string;
  readonly emptyLabel: string;
  readonly onSelect: (item: ComposerQuickPaletteItem) => void;
  readonly onClose: () => void;
}

/** Shared fuzzy picker for composer-adjacent actions that should never replace the editor. */
export class ComposerQuickPalette implements Component {
  readonly inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => this.handleTuiInput(event),
  };
  private readonly options: ComposerQuickPaletteOptions;
  private picker: SearchablePicker<ComposerQuickPaletteItem>;
  private results: readonly ComposerQuickPaletteItem[];

  constructor(options: ComposerQuickPaletteOptions) {
    this.options = options;
    this.results = [];
    this.picker = this.makePicker("");
  }

  invalidate(): void {
    this.picker.invalidate();
  }

  dispose(): void {
    this.picker.dispose();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, 12, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, rows, context);
  }

  handleInput(data: string): void {
    const previous = this.picker.getQuery();
    this.picker.handleInput(data);
    const query = this.picker.getQuery();
    if (previous !== query) this.rebuildPicker(query);
  }

  private renderRows(width: number, rows: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const rowBudget = Math.max(1, Math.floor(rows));
    const prompt = theme.fg("muted", truncateToWidth(this.options.prompt, safeWidth, "…"));
    if (rowBudget === 1) return [prompt];

    const dividerRows = rowBudget >= 4 ? 1 : 0;
    const pickerRows = Math.max(1, rowBudget - 1 - dividerRows);
    const pickerLines = this.picker.renderViewport(
      safeWidth,
      pickerRows,
      context?.offset(1 + dividerRows, 0),
    );
    const input = pickerLines[0] ?? "> ";
    const lines = [
      prompt,
      theme.fg("text", truncateToWidth(input, safeWidth, "")),
      ...(dividerRows === 0 ? [] : [theme.fg("borderAccent", "─".repeat(safeWidth))]),
      ...pickerLines.slice(1),
    ];
    if (this.results.length === 0 && lines.length < rowBudget) {
      lines.push(theme.fg("dim", truncateToWidth("backspace edit · esc close", safeWidth, "…")));
    }
    return lines.slice(0, rowBudget);
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") {
      this.handleInput(event.data);
      return;
    }
    this.picker.inputLayer.handleInput(event);
  }

  private makePicker(query: string): SearchablePicker<ComposerQuickPaletteItem> {
    this.results = fuzzyFilter(
      [...this.options.items],
      query,
      (item) => `${item.label} ${item.value} ${item.description} ${item.searchText ?? ""}`,
    );
    return new SearchablePicker({
      items: this.results.map((item) => ({
        value: item,
        label: item.label,
        description: item.description,
      })),
      initialQuery: query,
      searchText: () => query,
      emptyState: this.options.emptyLabel,
      noMatches: this.options.emptyLabel,
      maxVisibleRows: 9,
      legend: false,
      selectedIndex: 0,
      layout: {
        minPrimaryColumnWidth: 15,
        maxPrimaryColumnWidth: 30,
        regionIdPrefix: "composer-quick-palette",
      },
      onSelect: (selection) => this.options.onSelect(selection.value),
      onCancel: this.options.onClose,
    });
  }

  private rebuildPicker(query: string): void {
    const previous = this.picker;
    this.picker = this.makePicker(query);
    previous.dispose();
  }
}
