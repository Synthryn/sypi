import {
  type Component,
  fuzzyFilter,
  getKeybindings,
  Input,
  type RenderContext,
  SelectList,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
import { getSelectListTheme, theme } from "../theme/theme.ts";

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
  private readonly input = new Input();
  private results: readonly ComposerQuickPaletteItem[];
  private list: SelectList;

  constructor(options: ComposerQuickPaletteOptions) {
    this.options = options;
    this.results = options.items;
    this.input.focused = true;
    this.input.onSubmit = () => this.selectCurrent();
    this.input.onEscape = options.onClose;
    this.list = this.makeList();
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    return this.renderRows(width, 12, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    return this.renderRows(width, rows, context);
  }

  handleInput(data: string): void {
    const keybindings = getKeybindings();
    if (
      keybindings.matches(data, "tui.select.up") ||
      keybindings.matches(data, "tui.select.down")
    ) {
      this.list.handleInput(data);
      return;
    }
    const previous = this.input.getValue();
    this.input.handleInput(data);
    if (previous !== this.input.getValue()) this.refreshResults();
  }

  private renderRows(width: number, rows: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const rowBudget = Math.max(1, Math.floor(rows));
    const lines = [
      theme.fg("muted", truncateToWidth(this.options.prompt, safeWidth, "…")),
      theme.fg("text", truncateToWidth(this.input.render(safeWidth)[0] ?? "> ", safeWidth, "")),
    ];
    if (rowBudget >= 4) lines.push(theme.fg("borderAccent", "─".repeat(safeWidth)));
    const available = Math.max(0, rowBudget - lines.length);
    if (available === 0) return lines.slice(0, rowBudget);
    if (this.results.length === 0) {
      lines.push(
        theme.fg("muted", truncateToWidth(this.options.emptyLabel, safeWidth, "…")),
        theme.fg("dim", truncateToWidth("backspace edit · esc close", safeWidth, "…")),
      );
      return lines.slice(0, rowBudget);
    }
    this.list.setMaxVisible(available);
    return [
      ...lines,
      ...this.list.render(safeWidth, context?.offset(lines.length, 0)).slice(0, available),
    ];
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private selectCurrent(): void {
    const selected = this.list.getSelectedItem();
    if (selected === null) return;
    const item = this.results.find((candidate) => candidate.value === selected.value);
    if (item !== undefined) this.options.onSelect(item);
  }

  private makeList(): SelectList {
    const list = new SelectList(
      this.results.map((item) => ({
        value: item.value,
        label: item.label,
        description: item.description,
      })),
      9,
      getSelectListTheme(),
      {
        minPrimaryColumnWidth: 15,
        maxPrimaryColumnWidth: 30,
        regionIdPrefix: "composer-quick-palette",
      },
    );
    list.onSelect = (selected) => {
      const item = this.results.find((candidate) => candidate.value === selected.value);
      if (item !== undefined) this.options.onSelect(item);
    };
    list.onCancel = this.options.onClose;
    return list;
  }

  private refreshResults(): void {
    this.results = fuzzyFilter(
      [...this.options.items],
      this.input.getValue(),
      (item) => `${item.label} ${item.value} ${item.description} ${item.searchText ?? ""}`,
    );
    this.list = this.makeList();
  }
}
