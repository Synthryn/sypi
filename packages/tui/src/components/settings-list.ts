import { fuzzyFilter } from "../fuzzy.ts";
import { getKeybindings } from "../keybindings.ts";
import type { PointerIntent, RenderContext } from "../pointer-regions.ts";
import type { Component } from "../tui.ts";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "../utils.ts";
import { Input } from "./input.ts";

export interface SettingItem {
  /** Unique identifier for this setting */
  id: string;
  /** Display label (left side) */
  label: string;
  /** Optional description shown when selected */
  description?: string;
  /** Current value to display (right side) */
  currentValue: string;
  /** If provided, Enter/Space cycles through these values */
  values?: string[];
  /** If provided, Enter opens this submenu. Receives current value and done callback. */
  submenu?: (currentValue: string, done: (selectedValue?: string) => void) => Component;
  /** Optional stable visual group rendered before this setting. */
  group?: string;
  /** Extra terms that participate in search without cluttering the row. */
  searchTerms?: string;
  /** Optional row-owned change hook for settings with local state. */
  onChange?: (newValue: string) => void;
}

export interface SettingsListTheme {
  label: (text: string, selected: boolean) => string;
  value: (text: string, selected: boolean) => string;
  description: (text: string) => string;
  cursor: string;
  hint: (text: string) => string;
  /** Optional structural treatment for group headings. */
  group?: (text: string) => string;
}

export interface SettingsListOptions {
  enableSearch?: boolean;
  /** Require an explicit beginSearch call instead of filtering on every key. */
  explicitSearch?: boolean;
  initialItemId?: string;
  /** Blank rows between distinct setting groups. */
  groupSpacing?: number;
  /** Hide the selected item's detail block when the host renders its own inspector. */
  showDescription?: boolean;
  /** Hide the generic keyboard hint when a parent surface owns the footer. */
  showHint?: boolean;
  /** Format values for a host surface without changing the stored setting value. */
  formatValue?: (item: SettingItem) => string;
}

export class SettingsList implements Component {
  readonly pointerPolicy = "full" as const;
  private items: SettingItem[];
  private filteredItems: SettingItem[];
  private theme: SettingsListTheme;
  private selectedIndex = 0;
  private maxVisible: number;
  private onChange: (id: string, newValue: string) => void;
  private onCancel: () => void;
  private searchInput?: Input;
  private searchEnabled: boolean;
  private readonly explicitSearch: boolean;
  private searchMode = false;
  private searchRestoreId: string | undefined;
  private readonly showDescription: boolean;
  private readonly showHint: boolean;
  private readonly formatValue: (item: SettingItem) => string;
  private readonly groupSpacing: number;

  // Submenu state
  private submenuComponent: Component | null = null;
  private submenuItemIndex: number | null = null;

  constructor(
    items: SettingItem[],
    maxVisible: number,
    theme: SettingsListTheme,
    onChange: (id: string, newValue: string) => void,
    onCancel: () => void,
    options: SettingsListOptions = {},
  ) {
    this.items = items;
    this.filteredItems = items;
    this.maxVisible = maxVisible;
    this.theme = theme;
    this.onChange = onChange;
    this.onCancel = onCancel;
    this.searchEnabled = options.enableSearch ?? false;
    this.explicitSearch = options.explicitSearch ?? false;
    this.showDescription = options.showDescription ?? true;
    this.showHint = options.showHint ?? true;
    this.formatValue = options.formatValue ?? ((item) => item.currentValue);
    this.groupSpacing = Number.isFinite(options.groupSpacing)
      ? Math.max(0, Math.floor(options.groupSpacing ?? 0))
      : 0;
    if (this.searchEnabled) {
      this.searchInput = new Input();
    }
    const initialIndex =
      options.initialItemId === undefined
        ? -1
        : this.items.findIndex((item) => item.id === options.initialItemId);
    if (initialIndex >= 0) this.selectedIndex = initialIndex;
  }

  /** Grow or shrink the rendered row budget to fill a viewport-driven body. */
  setMaxVisible(rows: number): void {
    this.maxVisible = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
  }

  /** True while an item's submenu owns the input (hosts delegate raw keys). */
  isSubmenuOpen(): boolean {
    return this.submenuComponent !== null;
  }

  /** Begin an explicit list search and remember the cursor to restore on cancel. */
  beginSearch(): void {
    if (!this.searchEnabled || this.searchInput === undefined) return;
    this.searchRestoreId = this.selectedItemId();
    this.searchMode = true;
    this.searchInput.setValue("");
    this.applyFilter("");
  }

  /** True while the list's explicit search input owns typed characters. */
  isSearching(): boolean {
    return this.searchMode;
  }

  /** Leave explicit search and restore the selection that preceded it. */
  clearSearch(): void {
    if (!this.searchMode || this.searchInput === undefined) return;
    this.searchMode = false;
    this.searchInput.setValue("");
    this.applyFilter("");
    if (this.searchRestoreId !== undefined) {
      const index = this.items.findIndex((item) => item.id === this.searchRestoreId);
      if (index >= 0) this.selectedIndex = index;
    }
    this.searchRestoreId = undefined;
  }

  /** Id of the currently selected item, so a rebuilt list can keep the cursor. */
  selectedItemId(): string | undefined {
    const displayItems = this.searchEnabled ? this.filteredItems : this.items;
    return displayItems[this.selectedIndex]?.id;
  }

  /** Select and open a known item, used by deep-linking search results. */
  openItem(id: string): boolean {
    const index = this.items.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.selectedIndex = index;
    this.activateItem();
    return true;
  }

  /** Update an item's currentValue */
  updateValue(id: string, newValue: string): void {
    const item = this.items.find((i) => i.id === id);
    if (item) {
      item.currentValue = newValue;
    }
  }

  invalidate(): void {
    this.submenuComponent?.invalidate?.();
  }

  render(width: number, context?: RenderContext): string[] {
    // If submenu is active, render it instead
    if (this.submenuComponent) {
      return (
        this.submenuComponent.renderViewport?.(width, this.maxVisible, context) ??
        this.submenuComponent.render(width, context)
      );
    }

    return this.renderMainList(width, context);
  }

  private renderMainList(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];

    // The search row only appears once a query exists; an always-on empty
    // prompt reads as a stray "> " row above the list.
    if (
      this.searchEnabled &&
      this.searchInput &&
      (this.searchInput.getValue() !== "" || this.searchMode)
    ) {
      lines.push(...this.searchInput.render(width));
      lines.push("");
    }

    if (this.items.length === 0) {
      lines.push(this.theme.hint("  no settings available"));
      if (this.searchEnabled && this.showHint) {
        this.addHintLine(lines, width);
      }
      return lines;
    }

    const displayItems = this.searchEnabled ? this.filteredItems : this.items;
    if (displayItems.length === 0) {
      lines.push(truncateToWidth(this.theme.hint("  no matching settings"), width));
      if (this.showHint) this.addHintLine(lines, width);
      return lines;
    }

    // Group headings and the scroll marker consume terminal rows too. Keep
    // the selected setting visible while fitting the complete rendered slice
    // inside the host's row budget.
    const { startIndex, endIndex } = this.visibleRange(displayItems);

    // Calculate max label width for alignment
    // Keep a useful value/detail column in split settings panes. A fixed
    // 30-column label makes a 45–55-column pane look like a clipped table.
    const maxLabelWidth = Math.min(
      30,
      Math.max(12, Math.floor(width * 0.48)),
      Math.max(...this.items.map((item) => visibleWidth(item.label))),
    );

    // Render visible items
    for (let i = startIndex; i < endIndex; i++) {
      const item = displayItems[i];
      if (!item) continue;
      const previous = displayItems[i - 1];
      if (item.group !== undefined && (i === startIndex || item.group !== previous?.group)) {
        if (i > startIndex && this.groupSpacing > 0) {
          for (let gap = 0; gap < this.groupSpacing; gap += 1) lines.push("");
        }
        const renderGroup = this.theme.group ?? this.theme.hint;
        lines.push(truncateToWidth(renderGroup(`  ── ${item.group}`), width));
      }

      const isSelected = i === this.selectedIndex;
      const indent = item.group === undefined ? "" : "  ";
      const prefix = indent + (isSelected ? this.theme.cursor : "  ");
      const prefixWidth = visibleWidth(prefix);

      // Pad label to align values
      const labelPadded =
        item.label + " ".repeat(Math.max(0, maxLabelWidth - visibleWidth(item.label)));
      const labelText = this.theme.label(labelPadded, isSelected);

      // Calculate space for value
      const separator = "  ";
      const usedWidth = prefixWidth + maxLabelWidth + visibleWidth(separator);
      const valueMaxWidth = width - usedWidth - 2;

      const valueText = this.theme.value(
        truncateToWidth(this.formatValue(item), valueMaxWidth, "…"),
        isSelected,
      );

      lines.push(truncateToWidth(prefix + labelText + separator + valueText, width));
      context?.publish({
        id: `settings-item-${item.id}`,
        column: 0,
        row: lines.length - 1,
        width: Math.max(1, width),
        height: 1,
        activateOnRelease: true,
        handlePointer: (intent) => this.handlePointerIntent(i, intent),
      });
    }

    // Add scroll indicator if needed
    if (startIndex > 0 || endIndex < displayItems.length) {
      const scrollText = `  (${this.selectedIndex + 1}/${displayItems.length})`;
      lines.push(this.theme.hint(truncateToWidth(scrollText, width - 2, "")));
    }

    // Add description for selected item
    const selectedItem = displayItems[this.selectedIndex];
    if (this.showDescription && selectedItem?.description) {
      lines.push("");
      const wrappedDesc = wrapTextWithAnsi(selectedItem.description, width - 4);
      for (const line of wrappedDesc) {
        lines.push(this.theme.description(`  ${line}`));
      }
    }

    // Add hint
    if (this.showHint) this.addHintLine(lines, width);

    return lines;
  }

  private visibleRange(displayItems: readonly SettingItem[]): {
    startIndex: number;
    endIndex: number;
  } {
    const itemCount = displayItems.length;
    const itemWindow = Math.max(1, Math.min(itemCount, this.maxVisible));
    let startIndex = Math.max(
      0,
      Math.min(this.selectedIndex - Math.floor(itemWindow / 2), itemCount - itemWindow),
    );
    let endIndex = Math.min(startIndex + itemWindow, itemCount);

    while (
      this.renderedRows(displayItems, startIndex, endIndex) > this.maxVisible &&
      endIndex - startIndex > 1
    ) {
      const before = this.selectedIndex - startIndex;
      const after = endIndex - 1 - this.selectedIndex;
      if (after >= before) endIndex -= 1;
      else startIndex += 1;
    }

    return { startIndex, endIndex };
  }

  private renderedRows(
    displayItems: readonly SettingItem[],
    startIndex: number,
    endIndex: number,
  ): number {
    let rows = endIndex - startIndex;
    for (let index = startIndex; index < endIndex; index += 1) {
      const item = displayItems[index];
      const previous = displayItems[index - 1];
      if (item?.group !== undefined && (index === startIndex || item.group !== previous?.group)) {
        rows += 1 + (index === startIndex ? 0 : this.groupSpacing);
      }
    }
    if (startIndex > 0 || endIndex < displayItems.length) rows += 1;
    return rows;
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.selectIndex(index);
        return;
      case "activate":
        this.selectIndex(index);
        this.activateItem();
        return;
      case "dismiss":
        this.onCancel();
        return;
      case "scroll":
        // Momentum from a wheel or trackpad stops at list boundaries. Arrow
        // keys retain their deliberate wrap behavior.
        this.moveSelection(intent.delta, false);
    }
  }

  private selectIndex(index: number): void {
    const displayItems = this.searchEnabled ? this.filteredItems : this.items;
    this.selectedIndex = Math.max(0, Math.min(index, displayItems.length - 1));
  }

  private moveSelection(delta: number, wrap = true): void {
    const displayItems = this.searchEnabled ? this.filteredItems : this.items;
    if (displayItems.length === 0) return;
    const lastIndex = displayItems.length - 1;
    const next = this.selectedIndex + Math.trunc(delta);
    this.selectedIndex = wrap
      ? next < 0
        ? lastIndex
        : next > lastIndex
          ? 0
          : next
      : Math.max(0, Math.min(next, lastIndex));
  }

  handleInput(data: string): void {
    // If submenu is active, delegate all input to it
    // The submenu's onCancel (triggered by escape) will call done() which closes it
    if (this.submenuComponent) {
      this.submenuComponent.handleInput?.(data);
      return;
    }

    // Main list input handling
    const kb = getKeybindings();
    const displayItems = this.searchEnabled ? this.filteredItems : this.items;
    if (kb.matches(data, "tui.select.up")) {
      this.moveSelection(-1);
    } else if (kb.matches(data, "tui.select.down")) {
      this.moveSelection(1);
    } else if (kb.matches(data, "tui.select.pageUp")) {
      this.moveSelection(-this.pageSize(displayItems), false);
    } else if (kb.matches(data, "tui.select.pageDown")) {
      this.moveSelection(this.pageSize(displayItems), false);
    } else if (kb.matches(data, "tui.select.confirm") || data === " ") {
      this.activateItem();
    } else if (kb.matches(data, "tui.select.cancel")) {
      if (this.explicitSearch && this.searchMode) {
        this.clearSearch();
        return;
      }
      this.onCancel();
    } else if (this.searchEnabled && this.searchInput) {
      if (this.explicitSearch && !this.searchMode) return;
      const input = this.explicitSearch ? data : data.replace(/ /g, "");
      if (!input) return;
      this.searchInput.handleInput(input);
      this.applyFilter(this.searchInput.getValue());
    }
  }

  private pageSize(displayItems: readonly SettingItem[]): number {
    const { startIndex, endIndex } = this.visibleRange(displayItems);
    // The scroll marker is not a selectable item; page by the rendered item
    // window, not by the number of terminal rows left after that marker.
    return Math.max(1, endIndex - startIndex);
  }

  private activateItem(): void {
    const item = this.searchEnabled
      ? this.filteredItems[this.selectedIndex]
      : this.items[this.selectedIndex];
    if (!item) return;

    if (item.submenu) {
      // Open submenu, passing current value so it can pre-select correctly
      this.submenuItemIndex = this.selectedIndex;
      this.submenuComponent = item.submenu(item.currentValue, (selectedValue?: string) => {
        if (selectedValue !== undefined) {
          this.commitValue(item, selectedValue);
        }
        this.closeSubmenu();
      });
    } else if (item.values && item.values.length > 0) {
      // Cycle through values
      const currentIndex = item.values.indexOf(item.currentValue);
      const nextIndex = (currentIndex + 1) % item.values.length;
      const newValue = item.values[nextIndex];
      this.commitValue(item, newValue);
    }
  }

  private commitValue(item: SettingItem, value: string): void {
    item.currentValue = value;
    if (item.onChange !== undefined) item.onChange(value);
    else this.onChange(item.id, value);
  }

  private closeSubmenu(): void {
    this.submenuComponent = null;
    // Restore selection to the item that opened the submenu
    if (this.submenuItemIndex !== null) {
      this.selectedIndex = this.submenuItemIndex;
      this.submenuItemIndex = null;
    }
  }

  private applyFilter(query: string): void {
    this.filteredItems = fuzzyFilter(
      this.items,
      query,
      (item) => `${item.label} ${item.searchTerms ?? ""}`,
    );
    this.selectedIndex = 0;
  }

  private addHintLine(lines: string[], width: number): void {
    lines.push("");
    lines.push(
      truncateToWidth(
        this.theme.hint(
          this.searchEnabled
            ? "  ↑↓/wheel move  pgup/pgdn page  type to search  enter/space/click change  esc cancel"
            : "  ↑↓/wheel move  pgup/pgdn page  enter/space/click change  esc cancel",
        ),
        width,
      ),
    );
  }
}
