import { type RenderContext, type SettingItem } from "@synthryn/sypi-tui";
import type {
  SettingsContentComponent,
  SettingsContribution,
} from "../../../core/tui/settings-contributions.ts";
import { FocusScope, SettingsPanel } from "../../../core/tui/index.ts";
import { getSettingsListTheme, theme } from "../theme/theme.ts";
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

export function createSettingsCategoryPanel(options: SettingsCategoryPanelOptions): SettingsPanel {
  return new SettingsPanel({
    items: options.categories.map((category) => ({
      id: `category:${category}`,
      label: options.label(category),
      currentValue: options.description(category),
    })),
    initialItemId: `category:${options.selected}`,
    theme: getSettingsListTheme(),
    onCancel: options.cancel,
    showDescription: false,
    showHint: false,
    emptyStateMessage: "no settings categories available",
  });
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
