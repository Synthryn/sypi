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
  visibleWidth,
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

/** Full-catalog settings jump palette. It only navigates; Enter never changes a value. */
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
  private maxVisible = 12;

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
    this.maxVisible = Number.isFinite(rows) ? Math.max(3, Math.floor(rows)) : 12;
    this.list.setMaxVisible(this.maxVisible);
  }

  invalidate(): void {
    this.list.invalidate();
  }

  render(width: number, context?: RenderContext): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    const viewportRows = settingsViewportRows();
    this.setMaxVisible(Math.min(12, Math.max(3, viewportRows - 9)));
    const panelWidth = Math.min(safeWidth, 100);
    const innerWidth = Math.max(1, panelWidth - 4);
    const left = Math.max(0, Math.floor((safeWidth - panelWidth) / 2));
    const border = theme.fg("borderAccent", `╭${"─".repeat(innerWidth + 2)}╮`);
    const bottom = theme.fg("borderAccent", `╰${"─".repeat(innerWidth + 2)}╯`);
    const lines: string[] = [
      border,
      this.frameText(theme.bold(theme.fg("accent", "search all settings")), innerWidth, left),
      this.frameText(
        theme.fg("muted", "type a setting, group, or category · enter jump · esc close"),
        innerWidth,
        left,
      ),
      this.frameText(this.input.render(innerWidth)[0] ?? "> ", innerWidth, left),
      theme.fg("borderMuted", `${" ".repeat(left)}│${"─".repeat(innerWidth + 2)}│`),
    ];
    const listStart = lines.length;
    const previewListLines = this.results.length > 0 ? this.list.render(innerWidth) : [];
    const totalLines = listStart + previewListLines.length + (this.results.length === 0 ? 4 : 3);
    const top = Math.max(0, Math.floor((viewportRows - totalLines) / 2));
    const listLines =
      this.results.length > 0
        ? this.list.render(innerWidth, context?.offset(top + listStart, left + 2))
        : [];
    for (const line of listLines) lines.push(this.frameText(line, innerWidth, left));
    if (this.results.length === 0) {
      lines.push(this.frameText(theme.fg("muted", "no matching settings"), innerWidth, left));
    }
    lines.push(
      theme.fg("borderMuted", `${" ".repeat(left)}│${"─".repeat(innerWidth + 2)}│`),
      this.frameText(theme.fg("dim", "↑↓ move  enter jump  esc close"), innerWidth, left),
      bottom,
    );

    const bottomRows = Math.max(0, viewportRows - top - lines.length);
    return [
      ...Array.from({ length: top }, () => ""),
      ...lines,
      ...Array.from({ length: bottomRows }, () => ""),
    ];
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
      this.maxVisible,
      getSelectListTheme(),
      { minPrimaryColumnWidth: 18, maxPrimaryColumnWidth: 34 },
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

  private frameText(text: string, innerWidth: number, left: number): string {
    const clipped = truncateToWidth(text, innerWidth, "…");
    const padded = `${clipped}${" ".repeat(Math.max(0, innerWidth - visibleWidth(clipped)))}`;
    return `${" ".repeat(left)}${theme.fg("borderMuted", "│")} ${padded} ${theme.fg("borderMuted", "│")}`;
  }
}

function settingsViewportRows(): number {
  const rows = process.stdout.rows;
  if (typeof rows === "number" && Number.isFinite(rows) && rows > 0)
    return Math.max(12, Math.floor(rows));
  return 40;
}
