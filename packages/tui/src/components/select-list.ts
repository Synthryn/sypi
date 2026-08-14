import { getKeybindings } from "../keybindings.ts";
import type { CancelClaim } from "../cancel-resolver.ts";
import type { TuiInputEvent, TuiInputLayer } from "../input-authority.ts";
import type { PointerIntent, RenderContext } from "../pointer-regions.ts";
import type { Component } from "../tui.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";

const DEFAULT_PRIMARY_COLUMN_WIDTH = 32;
const PRIMARY_COLUMN_GAP = 2;
const MIN_DESCRIPTION_WIDTH = 10;

const normalizeToSingleLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();
const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(value, max));

export interface SelectItem {
  value: string;
  label: string;
  description?: string;
  /** A disabled item remains readable but never invokes selection. */
  disabled?: boolean;
}

export interface SelectListTheme {
  selectedPrefix: (text: string) => string;
  selectedText: (text: string) => string;
  description: (text: string) => string;
  scrollInfo: (text: string) => string;
  noMatch: (text: string) => string;
}

export interface SelectListTruncatePrimaryContext {
  text: string;
  maxWidth: number;
  columnWidth: number;
  item: SelectItem;
  isSelected: boolean;
}

export interface SelectListLayoutOptions {
  minPrimaryColumnWidth?: number;
  maxPrimaryColumnWidth?: number;
  truncatePrimary?: (context: SelectListTruncatePrimaryContext) => string;
  /** Blank rows between choices; pointer regions follow the added rows. */
  itemGap?: number;
  /** Prefix for pointer regions when more than one list shares a render context. */
  regionIdPrefix?: string;
}

export class SelectList implements Component {
  private items: SelectItem[] = [];
  private filteredItems: SelectItem[] = [];
  private selectedIndex: number = 0;
  private maxVisible: number = 5;
  private theme: SelectListTheme;
  private layout: SelectListLayoutOptions;

  public onSelect?: (item: SelectItem) => void;
  public onCancel?: () => void;
  public onSelectionChange?: (item: SelectItem) => void;
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;

  constructor(
    items: SelectItem[],
    maxVisible: number,
    theme: SelectListTheme,
    layout: SelectListLayoutOptions = {},
  ) {
    this.items = items;
    this.filteredItems = items;
    this.maxVisible = maxVisible;
    this.theme = theme;
    this.layout = layout;
    this.inputLayer = {
      pointerPolicy: "full",
      handleInput: (event) => this.handleTypedInput(event),
    };
    this.cancelClaim = {
      rung: "focused-layer",
      isActive: () => this.onCancel !== undefined,
      settle: () => this.onCancel?.(),
    };
  }

  setFilter(filter: string): void {
    this.filteredItems = this.items.filter((item) =>
      item.value.toLowerCase().startsWith(filter.toLowerCase()),
    );
    // Reset selection when filter changes
    this.selectedIndex = 0;
  }

  setSelectedIndex(index: number): void {
    this.selectedIndex = Math.max(0, Math.min(index, this.filteredItems.length - 1));
  }

  /** Grow or shrink the rendered choice budget to match a parent viewport. */
  setMaxVisible(rows: number): void {
    this.maxVisible = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    const lines: string[] = [];

    // If no items match filter, show message
    if (this.filteredItems.length === 0) {
      lines.push(this.theme.noMatch("  no matching commands"));
      return lines;
    }

    const primaryColumnWidth = this.getPrimaryColumnWidth();

    const { startIndex, endIndex } = this.visibleRange();

    // Render visible items
    for (let i = startIndex; i < endIndex; i++) {
      const item = this.filteredItems[i];
      if (!item) continue;

      const itemGap = this.getItemGap();
      if (i > startIndex && itemGap > 0) {
        for (let gap = 0; gap < itemGap; gap += 1) lines.push("");
      }

      const isSelected = i === this.selectedIndex;
      const descriptionSingleLine = item.description
        ? normalizeToSingleLine(item.description)
        : undefined;
      lines.push(
        this.renderItem(item, isSelected, width, descriptionSingleLine, primaryColumnWidth),
      );
      this.publishItemRegion(context, lines.length - 1, i, width);
    }

    // Add scroll indicators if needed
    if (startIndex > 0 || endIndex < this.filteredItems.length) {
      const scrollText = `  (${this.selectedIndex + 1}/${this.filteredItems.length})`;
      // Truncate if too long for terminal
      lines.push(this.theme.scrollInfo(truncateToWidth(scrollText, width - 2, "")));
    }

    return lines;
  }

  private visibleRange(): { startIndex: number; endIndex: number } {
    const itemCount = this.filteredItems.length;
    const itemGap = this.getItemGap();
    if (itemGap === 0) {
      const startIndex = Math.max(
        0,
        Math.min(this.selectedIndex - Math.floor(this.maxVisible / 2), itemCount - this.maxVisible),
      );
      return {
        startIndex,
        endIndex: Math.min(startIndex + this.maxVisible, itemCount),
      };
    }

    const itemWindow = this.itemsForBudget(itemCount, itemGap);
    const startIndex = Math.max(
      0,
      Math.min(this.selectedIndex - Math.floor(itemWindow / 2), itemCount - itemWindow),
    );
    return {
      startIndex,
      endIndex: Math.min(startIndex + itemWindow, itemCount),
    };
  }

  private itemsForBudget(itemCount: number, itemGap: number): number {
    const allRows = itemCount + Math.max(0, itemCount - 1) * itemGap;
    if (allRows <= this.maxVisible) return itemCount;
    const rowsForItems = Math.max(1, this.maxVisible - 1);
    return Math.max(1, Math.min(itemCount, Math.floor((rowsForItems + itemGap) / (itemGap + 1))));
  }

  private getItemGap(): number {
    const itemGap = this.layout.itemGap ?? 0;
    return Number.isFinite(itemGap) ? Math.max(0, Math.floor(itemGap)) : 0;
  }

  handleInput(keyData: string): void {
    const kb = getKeybindings();
    // Up arrow - wrap to bottom when at top
    if (kb.matches(keyData, "tui.select.up")) {
      this.moveSelection(-1);
    }
    // Down arrow - wrap to top when at bottom
    else if (kb.matches(keyData, "tui.select.down")) {
      this.moveSelection(1);
    }
    // Page navigation uses the rendered item window, preserving one row of
    // context while honoring custom keybindings.
    else if (kb.matches(keyData, "tui.select.pageUp")) {
      this.moveSelection(-this.pageSize, false);
    } else if (kb.matches(keyData, "tui.select.pageDown")) {
      this.moveSelection(this.pageSize, false);
    }
    // Enter
    else if (kb.matches(keyData, "tui.select.confirm")) {
      this.activateSelection();
    }
    // Escape, q, or Ctrl+C
    else if (keyData === "q" || kb.matches(keyData, "tui.select.cancel")) {
      if (this.onCancel) {
        this.onCancel();
      }
    }
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private publishItemRegion(
    context: RenderContext | undefined,
    row: number,
    index: number,
    width: number,
  ): void {
    if (context === undefined) return;
    context.publish({
      id: `${this.layout.regionIdPrefix ?? "select-item"}-${index}`,
      column: 0,
      row,
      width: Math.max(1, width),
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => this.handlePointerIntent(index, intent),
    });
  }

  private handlePointerIntent(index: number, intent: PointerIntent): void {
    switch (intent.kind) {
      case "hover":
        this.selectIndex(index);
        return;
      case "activate":
        this.selectIndex(index);
        this.activateSelection();
        return;
      case "dismiss":
        this.onCancel?.();
        return;
      case "scroll":
        // Momentum from a wheel or trackpad stops at list boundaries. Arrow
        // keys retain their deliberate wrap behavior.
        this.moveSelection(intent.delta, false);
        return;
    }
  }

  private moveSelection(delta: number, wrap = true): void {
    if (this.filteredItems.length === 0) return;
    const lastIndex = this.filteredItems.length - 1;
    const next = this.selectedIndex + Math.trunc(delta);
    this.selectIndex(wrap ? (next < 0 ? lastIndex : next > lastIndex ? 0 : next) : next);
  }

  private get pageSize(): number {
    const { startIndex, endIndex } = this.visibleRange();
    return Math.max(1, endIndex - startIndex - 1);
  }

  private selectIndex(index: number): void {
    const next = Math.max(0, Math.min(index, this.filteredItems.length - 1));
    if (next === this.selectedIndex) return;
    this.selectedIndex = next;
    this.notifySelectionChange();
  }

  private activateSelection(): void {
    const selectedItem = this.filteredItems[this.selectedIndex];
    if (selectedItem && !selectedItem.disabled) this.onSelect?.(selectedItem);
  }

  private renderItem(
    item: SelectItem,
    isSelected: boolean,
    width: number,
    descriptionSingleLine: string | undefined,
    primaryColumnWidth: number,
  ): string {
    const prefix = isSelected ? "→ " : "  ";
    const prefixWidth = visibleWidth(prefix);

    if (descriptionSingleLine && width > 40) {
      const effectivePrimaryColumnWidth = Math.max(
        1,
        Math.min(primaryColumnWidth, width - prefixWidth - 4),
      );
      const maxPrimaryWidth = Math.max(1, effectivePrimaryColumnWidth - PRIMARY_COLUMN_GAP);
      const truncatedValue = this.truncatePrimary(
        item,
        isSelected,
        maxPrimaryWidth,
        effectivePrimaryColumnWidth,
      );
      const truncatedValueWidth = visibleWidth(truncatedValue);
      const spacing = " ".repeat(Math.max(1, effectivePrimaryColumnWidth - truncatedValueWidth));
      const descriptionStart = prefixWidth + truncatedValueWidth + spacing.length;
      const remainingWidth = width - descriptionStart - 2; // -2 for safety

      if (remainingWidth > MIN_DESCRIPTION_WIDTH) {
        const truncatedDesc = truncateToWidth(descriptionSingleLine, remainingWidth, "…");
        if (isSelected) {
          return this.theme.selectedText(`${prefix}${truncatedValue}${spacing}${truncatedDesc}`);
        }

        const descText = this.theme.description(spacing + truncatedDesc);
        return prefix + truncatedValue + descText;
      }
    }

    const maxWidth = width - prefixWidth - 2;
    const truncatedValue = this.truncatePrimary(item, isSelected, maxWidth, maxWidth);
    if (isSelected) {
      return this.theme.selectedText(`${prefix}${truncatedValue}`);
    }

    return prefix + truncatedValue;
  }

  private getPrimaryColumnWidth(): number {
    const { min, max } = this.getPrimaryColumnBounds();
    const widestPrimary = this.filteredItems.reduce((widest, item) => {
      return Math.max(widest, visibleWidth(this.getDisplayValue(item)) + PRIMARY_COLUMN_GAP);
    }, 0);

    return clamp(widestPrimary, min, max);
  }

  private getPrimaryColumnBounds(): { min: number; max: number } {
    const rawMin =
      this.layout.minPrimaryColumnWidth ??
      this.layout.maxPrimaryColumnWidth ??
      DEFAULT_PRIMARY_COLUMN_WIDTH;
    const rawMax =
      this.layout.maxPrimaryColumnWidth ??
      this.layout.minPrimaryColumnWidth ??
      DEFAULT_PRIMARY_COLUMN_WIDTH;

    return {
      min: Math.max(1, Math.min(rawMin, rawMax)),
      max: Math.max(1, Math.max(rawMin, rawMax)),
    };
  }

  private truncatePrimary(
    item: SelectItem,
    isSelected: boolean,
    maxWidth: number,
    columnWidth: number,
  ): string {
    const displayValue = this.getDisplayValue(item);
    const truncatedValue = this.layout.truncatePrimary
      ? this.layout.truncatePrimary({
          text: displayValue,
          maxWidth,
          columnWidth,
          item,
          isSelected,
        })
      : truncateToWidth(displayValue, maxWidth, "…");

    return truncateToWidth(truncatedValue, maxWidth, "…");
  }

  private getDisplayValue(item: SelectItem): string {
    return item.label || item.value;
  }

  private notifySelectionChange(): void {
    const selectedItem = this.filteredItems[this.selectedIndex];
    if (selectedItem && this.onSelectionChange) {
      this.onSelectionChange(selectedItem);
    }
  }

  getSelectedItem(): SelectItem | null {
    const item = this.filteredItems[this.selectedIndex];
    return item || null;
  }
}
