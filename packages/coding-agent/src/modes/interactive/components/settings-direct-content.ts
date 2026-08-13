import {
  fuzzyFilter,
  getKeybindings,
  Input,
  type Component,
  type RenderContext,
  type RenderedRegion,
  SelectList,
  type SelectItem,
  type SettingItem,
  SettingsList,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import type {
  SettingsContentComponent,
  SettingsContribution,
} from "../../../core/tui/settings-contributions.ts";
import { FocusScope } from "../../../core/tui/focus-scope.ts";
import { Picker, type PickerSelection, type PickerTheme } from "../../../core/tui/picker.ts";
import { getSelectListTheme, getSettingsListTheme, theme } from "../theme/theme.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import { formatSettingValue } from "./settings-selector-presentation.ts";
import { SETTINGS_SUBMENU_SELECT_LIST_LAYOUT } from "./settings-submenus.ts";

interface CategoryRailOptions {
  readonly categories: readonly SettingsCategory[];
  readonly selected: SettingsCategory;
  readonly label: (category: SettingsCategory) => string;
  readonly description: (category: SettingsCategory) => string;
  readonly select: (category: SettingsCategory, open: boolean) => void;
  readonly cancel: () => void;
}

interface CategorySettingsListOptions {
  readonly items: readonly SettingItem[];
  readonly categoryLabel: string;
  readonly changeSetting: (id: string, newValue: string) => void;
  readonly close: () => void;
  readonly initialItemId?: string;
}

interface CapturedPickerRender {
  readonly lines: readonly string[];
  readonly regions: readonly RenderedRegion[];
}

const SETTINGS_PICKER_REGION_PREFIX = "settings-picker-item-";

function captureContext(regions: RenderedRegion[], rowOffset = 0, columnOffset = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({
        ...region,
        row: region.row + rowOffset,
        column: region.column + columnOffset,
      });
    },
    offset: (rows, columns = 0): RenderContext =>
      captureContext(regions, rowOffset + rows, columnOffset + columns),
  };
}

class SharedCategoryRail extends SelectList {
  private readonly entries: readonly {
    readonly category: SettingsCategory;
    readonly label: string;
    readonly description: string;
  }[];
  private readonly pickerTheme = getSelectListTheme();
  private picker: Picker<SettingsCategory>;
  private adapterSelectedIndex: number;
  private adapterMaxVisible: number;

  constructor(options: CategoryRailOptions) {
    const entries = options.categories.map((category) => ({
      category,
      label: options.label(category),
      description: options.description(category),
    }));
    const pickerTheme = getSelectListTheme();
    const categoryRows = Math.max(1, entries.length * 2 - 1);
    super([], categoryRows, pickerTheme);
    this.entries = entries;
    this.adapterSelectedIndex = Math.max(0, options.categories.indexOf(options.selected));
    this.adapterMaxVisible = categoryRows;
    this.onSelectionChange = (item): void => {
      const entry = this.entries[Number.parseInt(item.value, 10)];
      if (entry !== undefined) options.select(entry.category, false);
    };
    this.onSelect = (item): void => {
      const entry = this.entries[Number.parseInt(item.value, 10)];
      if (entry !== undefined) options.select(entry.category, true);
    };
    this.onCancel = options.cancel;
    this.picker = this.createPicker();
  }

  override setSelectedIndex(index: number): void {
    this.adapterSelectedIndex = Math.max(0, Math.min(Math.trunc(index), this.entries.length - 1));
    this.picker = this.createPicker();
  }

  override setMaxVisible(rows: number): void {
    this.adapterMaxVisible = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
  }

  override handleInput(data: string): void {
    this.picker.handleInput(data);
  }

  override invalidate(): void {
    this.picker.invalidate();
  }

  override render(width: number, context?: RenderContext): string[] {
    return this.picker.renderViewport(width, this.adapterMaxVisible, context);
  }

  override getSelectedItem(): SelectItem | null {
    const entry = this.entries[this.adapterSelectedIndex];
    return entry === undefined
      ? null
      : { value: entry.category, label: entry.label, description: entry.description };
  }

  private createPicker(): Picker<SettingsCategory> {
    return new Picker({
      items: this.entries.map((entry) => ({
        value: entry.category,
        label: entry.label,
        description: entry.description,
      })),
      selectedIndex: this.adapterSelectedIndex,
      theme: this.pickerTheme,
      legend: false,
      maxVisibleRows: Math.max(1, this.entries.length * 2 - 1),
      layout: {
        ...SETTINGS_SUBMENU_SELECT_LIST_LAYOUT,
        itemGap: 1,
        regionIdPrefix: "select-item",
      },
      onSelectionChange: (selection): void => {
        this.adapterSelectedIndex = selection.index;
        this.onSelectionChange?.({
          value: String(selection.index),
          label: selection.item.label,
          ...(selection.item.description === undefined
            ? {}
            : { description: selection.item.description }),
        });
      },
      onSelect: (selection): void => {
        this.adapterSelectedIndex = selection.index;
        this.onSelect?.({
          value: String(selection.index),
          label: selection.item.label,
          ...(selection.item.description === undefined
            ? {}
            : { description: selection.item.description }),
        });
      },
      onCancel: (): void => this.onCancel?.(),
    });
  }
}

class SharedCategorySettingsList extends SettingsList {
  private readonly adapterItems: SettingItem[];
  private adapterFilteredItems: SettingItem[];
  private readonly adapterTheme = getSettingsListTheme();
  private readonly adapterPickerTheme: PickerTheme;
  private readonly adapterChange: (id: string, newValue: string) => void;
  private readonly adapterClose: () => void;
  private readonly adapterSearchInput = new Input();
  private adapterPicker: Picker<string>;
  private adapterSelectedId: string | undefined;
  private adapterSearchMode = false;
  private adapterSearchRestoreId: string | undefined;
  private adapterMaxVisible = 10;
  private adapterSubmenu: FocusScope | undefined;
  private adapterSubmenuContent: Component | undefined;
  private adapterSubmenuItemId: string | undefined;

  constructor(options: CategorySettingsListOptions) {
    const settingsTheme = getSettingsListTheme();
    super([], 10, settingsTheme, options.changeSetting, options.close);
    this.adapterItems = options.items.map((item) => {
      if (item.group !== options.categoryLabel) return item;
      const { group: _group, ...withoutCategory } = item;
      return withoutCategory;
    });
    this.adapterFilteredItems = [...this.adapterItems];
    this.adapterChange = options.changeSetting;
    this.adapterClose = options.close;
    this.adapterSelectedId =
      options.initialItemId !== undefined &&
      this.adapterItems.some((item) => item.id === options.initialItemId)
        ? options.initialItemId
        : this.adapterItems[0]?.id;
    const selectTheme = getSelectListTheme();
    this.adapterPickerTheme = {
      ...selectTheme,
      selectedText: (text): string =>
        text.startsWith("→ ") ? `${this.adapterTheme.cursor}${text.slice(2)}` : text,
      description: (text): string => text,
      scrollInfo: this.adapterTheme.hint,
      noMatch: this.adapterTheme.hint,
      emptyState: this.adapterTheme.hint,
    };
    this.adapterPicker = this.createPicker();
  }

  override setMaxVisible(rows: number): void {
    this.adapterMaxVisible = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
  }

  override isSubmenuOpen(): boolean {
    return this.adapterSubmenu !== undefined;
  }

  override beginSearch(): void {
    this.adapterSearchRestoreId = this.selectedItemId();
    this.adapterSearchMode = true;
    this.adapterSearchInput.setValue("");
    this.adapterApplyFilter("");
  }

  override isSearching(): boolean {
    return this.adapterSearchMode;
  }

  override clearSearch(): void {
    if (!this.adapterSearchMode) return;
    const restoreId = this.adapterSearchRestoreId;
    this.adapterSearchMode = false;
    this.adapterSearchRestoreId = undefined;
    this.adapterSearchInput.setValue("");
    this.adapterApplyFilter("");
    if (restoreId !== undefined && this.adapterItems.some((item) => item.id === restoreId)) {
      this.adapterSelectedId = restoreId;
      this.adapterPicker = this.createPicker();
    }
  }

  override selectedItemId(): string | undefined {
    return this.adapterSelectedId;
  }

  override openItem(id: string): boolean {
    const item = this.adapterItems.find((candidate) => candidate.id === id);
    if (item === undefined) return false;
    this.adapterSelectedId = item.id;
    this.adapterActivateItem(item);
    return true;
  }

  override updateValue(id: string, newValue: string): void {
    const item = this.adapterItems.find((candidate) => candidate.id === id);
    if (item === undefined) return;
    item.currentValue = newValue;
    this.adapterPicker = this.createPicker();
  }

  override invalidate(): void {
    this.adapterSearchInput.invalidate();
    this.adapterPicker.invalidate();
    this.adapterSubmenu?.invalidate();
  }

  override render(width: number, context?: RenderContext): string[] {
    if (this.adapterSubmenu !== undefined) {
      return this.adapterSubmenu.render(width, context);
    }
    return this.renderList(width, context);
  }

  override handleInput(data: string): void {
    if (this.adapterSubmenu !== undefined) {
      if (data === "\t" || data === "\u001b[Z") {
        this.adapterSubmenuContent?.handleInput?.(data);
      } else {
        this.adapterSubmenu.handleInput(data);
      }
      return;
    }

    const keybindings = getKeybindings();
    if (
      keybindings.matches(data, "tui.select.up") ||
      keybindings.matches(data, "tui.select.down") ||
      keybindings.matches(data, "tui.select.pageUp") ||
      keybindings.matches(data, "tui.select.pageDown") ||
      keybindings.matches(data, "tui.select.confirm")
    ) {
      this.adapterPicker.handleInput(data);
      return;
    }
    if (data === " ") {
      const item = this.selectedItem();
      if (item !== undefined) this.adapterActivateItem(item);
      return;
    }
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.adapterClose();
      return;
    }

    const input = data.replaceAll(" ", "");
    if (input === "") return;
    this.adapterSearchInput.handleInput(input);
    this.adapterApplyFilter(this.adapterSearchInput.getValue());
  }

  dispose(): void {
    this.adapterSubmenu?.dispose();
    this.adapterSubmenu = undefined;
    this.adapterSubmenuContent = undefined;
  }

  private createPicker(): Picker<string> {
    const items = this.adapterFilteredItems.map((item) => ({ value: item.id, label: item.label }));
    const selectedValue = items.some((item) => item.value === this.adapterSelectedId)
      ? this.adapterSelectedId
      : items[0]?.value;
    const common = {
      items,
      theme: this.adapterPickerTheme,
      legend: false as const,
      emptyState:
        this.adapterItems.length === 0 ? "  no settings available" : "  no matching settings",
      maxVisibleRows: Math.max(1, items.length),
      layout: {
        minPrimaryColumnWidth: 1,
        maxPrimaryColumnWidth: 512,
        regionIdPrefix: SETTINGS_PICKER_REGION_PREFIX.slice(0, -1),
        truncatePrimary: (context: {
          readonly maxWidth: number;
          readonly item: SelectItem;
          readonly isSelected: boolean;
        }): string => {
          const item = this.adapterFilteredItems[Number.parseInt(context.item.value, 10)];
          return item === undefined
            ? ""
            : this.renderSettingRow(item, context.isSelected, context.maxWidth);
        },
      },
      onSelectionChange: (selection: PickerSelection<string>): void => {
        this.adapterSelectedId = selection.value;
      },
      onSelect: (selection: PickerSelection<string>): void => {
        this.adapterSelectedId = selection.value;
        const item = this.adapterItems.find((candidate) => candidate.id === selection.value);
        if (item !== undefined) this.adapterActivateItem(item);
      },
      onCancel: this.adapterClose,
    };
    return selectedValue === undefined
      ? new Picker({ ...common, selectedIndex: 0 })
      : new Picker({ ...common, selectedValue });
  }

  private renderSettingRow(item: SettingItem, selected: boolean, maxWidth: number): string {
    const widestLabel = this.adapterItems.reduce(
      (widest, candidate) => Math.max(widest, visibleWidth(candidate.label)),
      0,
    );
    const preferredLabelWidth = Math.min(
      30,
      Math.max(12, Math.floor((maxWidth + 4) * 0.48)),
      widestLabel,
    );
    const labelWidth = Math.max(1, Math.min(preferredLabelWidth, maxWidth - 2));
    const label = truncateToWidth(item.label, labelWidth, "…");
    const paddedLabel = label + " ".repeat(Math.max(0, labelWidth - visibleWidth(label)));
    const valueWidth = Math.max(1, maxWidth - labelWidth - 2);
    const value = truncateToWidth(formatSettingValue(item), valueWidth, "…");
    return `${this.adapterTheme.label(paddedLabel, selected)}  ${this.adapterTheme.value(value, selected)}`;
  }

  private renderList(width: number, context?: RenderContext): string[] {
    const queryVisible = this.adapterSearchMode || this.adapterSearchInput.getValue() !== "";
    const queryLines = queryVisible ? [...this.adapterSearchInput.render(width), ""] : [];
    if (queryLines.length >= this.adapterMaxVisible) {
      return queryLines.slice(0, this.adapterMaxVisible);
    }

    const bodyRows = Math.max(1, this.adapterMaxVisible - queryLines.length);
    let pickerRows = bodyRows;
    let body = this.capturePicker(width, pickerRows, bodyRows > 1);
    while (body.lines.length > bodyRows && pickerRows > 1) {
      pickerRows -= 1;
      body = this.capturePicker(width, pickerRows, bodyRows > 1);
    }
    for (const region of body.regions) {
      context?.publish({ ...region, row: region.row + queryLines.length });
    }
    return [...queryLines, ...body.lines].slice(0, this.adapterMaxVisible);
  }

  private capturePicker(width: number, rows: number, showGroups: boolean): CapturedPickerRender {
    const captured: RenderedRegion[] = [];
    const pickerLines = this.adapterPicker.renderViewport(width, rows, captureContext(captured));
    const regionByRow = new Map(captured.map((region) => [region.row, region]));
    const lines: string[] = [];
    const regions: RenderedRegion[] = [];
    let firstVisibleItem = true;

    for (let row = 0; row < pickerLines.length; row += 1) {
      const line = pickerLines[row];
      if (line === undefined) continue;
      const region = regionByRow.get(row);
      if (region === undefined || !region.id.startsWith(SETTINGS_PICKER_REGION_PREFIX)) {
        lines.push(line);
        continue;
      }
      const index = Number.parseInt(region.id.slice(SETTINGS_PICKER_REGION_PREFIX.length), 10);
      const item = this.adapterFilteredItems[index];
      if (item === undefined) continue;
      const previous = this.adapterFilteredItems[index - 1];
      const startsGroup =
        item.group !== undefined && (firstVisibleItem || item.group !== previous?.group);
      if (showGroups && startsGroup) {
        if (!firstVisibleItem) lines.push("");
        const renderGroup = this.adapterTheme.group ?? this.adapterTheme.hint;
        lines.push(truncateToWidth(renderGroup(`  ── ${item.group}`), width));
      }
      regions.push({
        ...region,
        id: `settings-item-${item.id}`,
        row: lines.length,
      });
      lines.push(line);
      firstVisibleItem = false;
    }
    return { lines, regions };
  }

  private selectedItem(): SettingItem | undefined {
    return this.adapterItems.find((item) => item.id === this.adapterSelectedId);
  }

  private adapterActivateItem(item: SettingItem): void {
    if (item.submenu !== undefined) {
      this.openSubmenu(item);
      return;
    }
    if (item.values === undefined || item.values.length === 0) return;
    const currentIndex = item.values.indexOf(item.currentValue);
    const value = item.values[(currentIndex + 1) % item.values.length];
    if (value !== undefined) this.adapterCommitValue(item, value);
  }

  private openSubmenu(item: SettingItem): void {
    const factory = item.submenu;
    if (factory === undefined) return;
    let settled = false;
    const component = factory(item.currentValue, (selectedValue): void => {
      settled = true;
      if (selectedValue !== undefined) this.adapterCommitValue(item, selectedValue);
      this.adapterCloseSubmenu();
    });
    if (settled) {
      component.dispose?.();
      return;
    }
    this.adapterSubmenuItemId = item.id;
    this.adapterSubmenuContent = component;
    this.adapterSubmenu = new FocusScope([component], {
      childOwnership: "owned",
      renderActive: (child, _state, width, context): string[] =>
        child.renderViewport?.(width, this.adapterMaxVisible, context) ??
        child.render(width, context),
    });
    this.adapterSubmenu.focused = true;
  }

  private adapterCloseSubmenu(): void {
    this.adapterSubmenu?.dispose();
    this.adapterSubmenu = undefined;
    this.adapterSubmenuContent = undefined;
    if (this.adapterSubmenuItemId !== undefined) {
      this.adapterSelectedId = this.adapterSubmenuItemId;
      this.adapterSubmenuItemId = undefined;
      this.adapterPicker = this.createPicker();
    }
  }

  private adapterCommitValue(item: SettingItem, value: string): void {
    item.currentValue = value;
    if (item.onChange !== undefined) item.onChange(value);
    else this.adapterChange(item.id, value);
    this.adapterPicker = this.createPicker();
  }

  private adapterApplyFilter(query: string): void {
    this.adapterFilteredItems = fuzzyFilter(
      this.adapterItems,
      query,
      (item) => `${item.label} ${item.searchTerms ?? ""}`,
    );
    this.adapterSelectedId = this.adapterFilteredItems[0]?.id;
    this.adapterPicker = this.createPicker();
  }
}

interface MountedSettingsContent {
  readonly content: SettingsContentComponent;
  readonly focus: FocusScope;
}

/** Index and validate extension-owned content mounted directly in a tab. */
export function settingsContentByCategory(
  contributions: ReadonlyMap<string, SettingsContribution>,
): ReadonlyMap<SettingsCategory, SettingsContribution> {
  const contentByCategory = new Map<SettingsCategory, SettingsContribution>();
  for (const contribution of contributions.values()) {
    if (contribution.content === undefined) continue;
    const category = contribution.tab ?? contribution.category;
    const existing = contentByCategory.get(category);
    if (existing !== undefined) {
      throw new Error(
        `settings tab has multiple direct content registrations: ${category} (${existing.id}, ${contribution.id})`,
      );
    }
    contentByCategory.set(category, contribution);
  }
  return contentByCategory;
}

export function createCategorySettingsList(options: CategorySettingsListOptions): SettingsList {
  return new SharedCategorySettingsList(options);
}

export function createSettingsCategoryRail(options: CategoryRailOptions): SelectList {
  return new SharedCategoryRail(options);
}

/** Own the lifecycle of extension content while Settings owns layout and focus. */
export class SettingsDirectContentController {
  private readonly mounted = new Map<SettingsCategory, MountedSettingsContent>();
  private readonly contributions: ReadonlyMap<SettingsCategory, SettingsContribution>;
  private readonly requestRender: () => void;
  private readonly closeSettings: () => void;

  constructor(
    contributions: ReadonlyMap<SettingsCategory, SettingsContribution>,
    requestRender: () => void,
    close: () => void,
  ) {
    this.contributions = contributions;
    this.requestRender = requestRender;
    this.closeSettings = close;
  }

  has(category: SettingsCategory): boolean {
    return this.contributions.has(category);
  }

  description(category: SettingsCategory): string | undefined {
    return this.contributions.get(category)?.description;
  }

  handleInput(category: SettingsCategory, data: string): void {
    this.component(category, true)?.focus.handleInput(data);
  }

  dismiss(category: SettingsCategory): void {
    this.mounted.get(category)?.focus.dispose();
    this.mounted.delete(category);
    this.closeSettings();
    this.requestRender();
  }

  cancelOrDismiss(category: SettingsCategory, data: string): void {
    const mounted = this.component(category, true);
    const claim = mounted?.focus.cancelClaim;
    if (claim?.isActive() === true) {
      claim.settle({ kind: "keyboard", data });
      this.requestRender();
      return;
    }
    this.dismiss(category);
  }

  render(
    category: SettingsCategory,
    width: number,
    focused: boolean,
    context?: RenderContext,
  ): string[] {
    if (!focused) {
      const mounted = this.mounted.get(category);
      if (mounted !== undefined) mounted.focus.focused = false;
      return [theme.fg("muted", "enter to open")];
    }
    const mounted = this.component(category, true);
    if (mounted === undefined) return [];
    mounted.focus.focused = true;
    return mounted.focus.render(width, context);
  }

  setViewportRows(category: SettingsCategory, rows: number, focused: boolean): void {
    this.component(category, focused)?.content.setViewportRows?.(rows);
  }

  invalidate(): void {
    for (const mounted of this.mounted.values()) mounted.focus.invalidate();
  }

  dispose(): void {
    for (const mounted of this.mounted.values()) mounted.focus.dispose();
    this.mounted.clear();
  }

  private component(
    category: SettingsCategory,
    mount: boolean,
  ): MountedSettingsContent | undefined {
    const existing = this.mounted.get(category);
    if (existing !== undefined || !mount) return existing;
    const factory = this.contributions.get(category)?.content;
    if (factory === undefined) return undefined;
    let closed = false;
    const content = factory({
      foreground: (color, text) => theme.fg(color, text),
      requestRender: this.requestRender,
      close: () => {
        closed = true;
        this.dismiss(category);
      },
    });
    if (closed) {
      content.dispose?.();
      return undefined;
    }
    const focus = new FocusScope([content], { childOwnership: "owned" });
    focus.focused = true;
    const mounted = { content, focus };
    this.mounted.set(category, mounted);
    return mounted;
  }
}
