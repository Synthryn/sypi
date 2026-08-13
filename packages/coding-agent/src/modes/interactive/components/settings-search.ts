import {
  fuzzyFilter,
  getKeybindings,
  Input,
  type RenderContext,
  SelectList,
  type SettingItem,
  type TuiInputEvent,
  type TuiInputLayer,
  truncateToWidth,
} from "@synthryn/sypi-tui";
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
  private readonly input: Input;
  private readonly entries: readonly SearchEntry[];
  private results: readonly SearchEntry[];
  private list: SelectList;
  private maxRows = 12;

  constructor(options: SettingsSearchOptions) {
    this.options = options;
    this.entries = options.items.map((item) => ({
      item,
      categoryLabel: options.categoryLabel(item.id),
    }));
    this.results = this.entries;
    this.input = new Input();
    this.input.focused = true;
    this.input.onSubmit = () => {
      const selected = this.list.getSelectedItem();
      if (selected !== null) this.options.onSelect(selected.value);
    };
    this.input.onEscape = options.onClose;
    this.list = this.makeList();
  }

  setMaxVisible(rows: number): void {
    this.maxRows = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 12;
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const rowBudget = this.maxRows;
    const input = this.input.render(safeWidth)[0] ?? "> ";
    const lines: string[] = [];
    if (rowBudget >= 6) {
      lines.push(
        theme.fg("muted", truncateToWidth("type a setting, category, or keyword", safeWidth, "…")),
      );
    }
    lines.push(theme.fg("text", truncateToWidth(input, safeWidth, "")));
    if (rowBudget >= 3) lines.push(theme.fg("borderAccent", "─".repeat(safeWidth)));
    if (rowBudget >= 5) {
      const query = this.input.getValue();
      const summary =
        query === ""
          ? `${this.results.length} settings`
          : `${this.results.length} match${this.results.length === 1 ? "" : "es"} for "${query}"`;
      lines.push(theme.fg("dim", truncateToWidth(summary, safeWidth, "…")));
    }

    const resultRows = Math.max(0, rowBudget - lines.length);
    if (resultRows === 0) return lines.slice(0, rowBudget);
    if (this.results.length === 0) {
      return [
        ...lines,
        theme.fg(
          "muted",
          truncateToWidth(`no settings match "${this.input.getValue()}"`, safeWidth, "…"),
        ),
        theme.fg("dim", truncateToWidth("backspace edit · esc close", safeWidth, "…")),
      ].slice(0, rowBudget);
    }

    const scrollRows = this.results.length > resultRows && resultRows > 1 ? 1 : 0;
    this.list.setMaxVisible(Math.max(1, resultRows - scrollRows));
    const listLines = this.list.render(safeWidth, context?.offset(lines.length, 0));
    return [...lines, ...listLines.slice(0, resultRows)];
  }

  handleInput(data: string): void {
    const kb = getKeybindings();
    if (kb.matches(data, "tui.select.up") || kb.matches(data, "tui.select.down")) {
      this.list.handleInput(data);
      return;
    }
    const before = this.input.getValue();
    this.input.handleInput(data);
    if (before !== this.input.getValue()) this.refreshResults();
  }

  private handleTuiInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private makeList(): SelectList {
    const list = new SelectList(
      this.results.map((entry) => ({
        value: entry.item.id,
        label: entry.item.label,
        description: `${entry.categoryLabel} · current ${formatSettingValue(entry.item)}${
          entry.item.description === undefined ? "" : ` · ${entry.item.description}`
        }`,
      })),
      this.maxRows,
      getSelectListTheme(),
      {
        minPrimaryColumnWidth: 18,
        maxPrimaryColumnWidth: 34,
        regionIdPrefix: "settings-search-result",
      },
    );
    list.onSelect = (item) => this.options.onSelect(item.value);
    list.onCancel = this.options.onClose;
    return list;
  }

  private refreshResults(): void {
    this.results = fuzzyFilter(
      [...this.entries],
      this.input.getValue(),
      (entry) =>
        `${entry.item.label} ${entry.item.id} ${entry.item.group ?? ""} ${entry.categoryLabel} ${entry.item.searchTerms ?? ""} ${entry.item.description ?? ""}`,
    );
    this.list = this.makeList();
  }

  getSelectedSetting(): SettingItem | undefined {
    const selected = this.list.getSelectedItem();
    if (selected === null) return undefined;
    return this.results.find((entry) => entry.item.id === selected.value)?.item;
  }
}
