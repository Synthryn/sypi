import { type RenderContext, type SettingItem } from "@synthryn/sypi-tui";
import type {
  SettingsContentComponent,
  SettingsContribution,
} from "../../../core/tui/settings-contributions.ts";
import { FocusScope, Picker, SettingsPanel, type PickerTheme } from "../../../core/tui/index.ts";
import { getSelectListTheme, getSettingsListTheme, theme } from "../theme/theme.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import { formatSettingValue } from "./settings-selector-presentation.ts";

interface CategorySettingsPanelOptions {
  readonly items: readonly SettingItem[];
  readonly categoryLabel: string;
  readonly changeSetting: (id: string, newValue: string) => void;
  readonly close: () => void;
  readonly initialItemId?: string;
}

interface SettingsCategoryPanelOptions {
  readonly categories: readonly SettingsCategory[];
  readonly selected: SettingsCategory;
  readonly label: (category: SettingsCategory) => string;
  readonly description: (category: SettingsCategory) => string;
  readonly cancel: () => void;
}

/** Category rail with the wider, spaced rows used by the pre-panel settings board. */
class SettingsCategoryPanel extends SettingsPanel {
  private readonly categories: readonly SettingsCategory[];
  private readonly picker: Picker<SettingsCategory>;
  private pickerMaxVisible: number;
  private categoryPanelDisposed = false;

  constructor(options: SettingsCategoryPanelOptions) {
    const items = options.categories.map((category) => ({
      id: `category:${category}`,
      label: options.label(category),
      currentValue: options.description(category),
    }));
    super({
      items,
      initialItemId: `category:${options.selected}`,
      theme: getSettingsListTheme(),
      onCancel: options.cancel,
      showDescription: false,
      showHint: false,
      emptyStateMessage: "no settings categories available",
    });
    this.categories = [...options.categories];
    this.pickerMaxVisible = Math.max(1, this.categories.length * 2 - 1);
    const selectTheme = getSelectListTheme();
    const pickerTheme: PickerTheme = {
      selectedPrefix: (text) => (this.focused ? selectTheme.selectedPrefix(text) : text),
      selectedText: (text) =>
        this.focused ? theme.bold(theme.fg("accent", text)) : text.replace(/^→ /u, "  "),
      description: selectTheme.description,
      scrollInfo: selectTheme.scrollInfo,
      noMatch: selectTheme.noMatch,
    };
    this.picker = new Picker({
      items: this.categories.map((category, index) => ({
        value: category,
        label: items[index]?.label ?? category,
        description: items[index]?.currentValue,
      })),
      selectedValue: options.selected,
      theme: pickerTheme,
      legend: false,
      maxVisibleRows: this.pickerMaxVisible,
      layout: { itemGap: 1, regionIdPrefix: "select-item" },
      onSelectionChange: (): void => undefined,
      onSelect: (): void => undefined,
      onCancel: options.cancel,
    });
  }

  override selectedItemId(): string | undefined {
    const selection = this.picker.getSelection();
    return selection === undefined ? undefined : `category:${selection.value}`;
  }

  override setMaxVisible(rows: number): void {
    if (this.categoryPanelDisposed) return;
    this.pickerMaxVisible = Number.isFinite(rows) ? Math.max(1, Math.floor(rows)) : 1;
    super.setMaxVisible(rows);
  }

  override handleInput(data: string): void {
    if (this.categoryPanelDisposed || !this.focused) return;
    this.picker.handleInput(data);
  }

  override render(width: number, context?: RenderContext): string[] {
    if (this.categoryPanelDisposed) return [];
    return this.picker.renderViewport(width, this.pickerMaxVisible, this.pickerContext(context));
  }

  override renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    if (this.categoryPanelDisposed) return [];
    return this.picker.renderViewport(width, rows, this.pickerContext(context));
  }

  override invalidate(): void {
    if (this.categoryPanelDisposed) return;
    super.invalidate();
    this.picker.invalidate();
  }

  override dispose(): void {
    if (this.categoryPanelDisposed) return;
    this.categoryPanelDisposed = true;
    super.dispose();
  }

  private pickerContext(context: RenderContext | undefined): RenderContext | undefined {
    if (context === undefined) return undefined;
    const remap = (source: RenderContext): RenderContext => ({
      publish: (region): void => {
        const match = /^select-item-(\d+)$/u.exec(region.id);
        const index = match === null ? undefined : Number.parseInt(match[1] ?? "", 10);
        const category = index === undefined ? undefined : this.categories[index];
        source.publish({
          ...region,
          ...(category === undefined ? {} : { id: `settings-item-category:${category}` }),
          handlePointer: (intent): void => {
            if (intent.kind !== "dismiss" && intent.copyMode !== true) this.focused = true;
            region.handlePointer(intent);
          },
        });
      },
      offset: (rows, columns = 0): RenderContext => remap(source.offset(rows, columns)),
      ...(source.setBounds === undefined
        ? {}
        : {
            setBounds: (
              bounds: Parameters<NonNullable<RenderContext["setBounds"]>>[0],
              anchor: Parameters<NonNullable<RenderContext["setBounds"]>>[1],
            ): void => {
              source.setBounds?.(bounds, anchor);
            },
          }),
    });
    return remap(context);
  }
}

export function createSettingsCategoryPanel(options: SettingsCategoryPanelOptions): SettingsPanel {
  return new SettingsCategoryPanel(options);
}

export function createCategorySettingsPanel(options: CategorySettingsPanelOptions): SettingsPanel {
  const items = options.items.map((item): SettingItem => {
    const group = item.group === options.categoryLabel ? undefined : item.group;
    return {
      ...item,
      ...(group === undefined ? { group: undefined } : { group }),
      onChange: (newValue): void => {
        item.currentValue = newValue;
        if (item.onChange !== undefined) item.onChange(newValue);
        else options.changeSetting(item.id, newValue);
      },
    };
  });
  return new SettingsPanel({
    items,
    theme: getSettingsListTheme(),
    onCancel: options.close,
    enableSearch: true,
    groupSpacing: 1,
    showDescription: false,
    showHint: false,
    formatValue: formatSettingValue,
    emptyStateMessage: "no settings available",
    noMatchMessage: "no matching settings",
    ...(options.initialItemId === undefined ? {} : { initialItemId: options.initialItemId }),
  });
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
