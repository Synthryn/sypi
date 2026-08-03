import type { SettingItem } from "@synthryn/sypi-tui";

export type SettingsCategory =
  | "profiles"
  | "appearance"
  | "interaction"
  | "models"
  | "integrations"
  | "extensions"
  | "permissions"
  | "diagnostics"
  | "advanced";

export interface SettingsDeepLink {
  readonly category: SettingsCategory;
  readonly settingId?: string;
}

export const SETTINGS_CATEGORY_ORDER: readonly SettingsCategory[] = [
  "profiles",
  "appearance",
  "interaction",
  "models",
  "integrations",
  "extensions",
  "permissions",
  "diagnostics",
  "advanced",
];

const CATEGORY_LABELS: Readonly<Record<SettingsCategory, string>> = {
  profiles: "Profiles",
  appearance: "Appearance",
  interaction: "Interaction",
  models: "Models & providers",
  integrations: "Integrations",
  extensions: "Extensions",
  permissions: "Permissions",
  diagnostics: "Diagnostics",
  advanced: "Advanced",
};

const CATEGORY_BY_SETTING: Readonly<Record<string, SettingsCategory>> = {
  profiles: "profiles",
  theme: "appearance",
  presentation: "appearance",
  "statusline-order": "appearance",
  "show-images": "appearance",
  "image-width-cells": "appearance",
  "auto-resize-images": "appearance",
  "block-images": "appearance",
  "editor-padding": "appearance",
  "output-padding": "appearance",
  "show-hardware-cursor": "interaction",
  "autocomplete-max-visible": "interaction",
  "steering-mode": "interaction",
  "follow-up-mode": "interaction",
  "hide-thinking": "interaction",
  "show-cache-miss-notices": "interaction",
  autocompact: "interaction",
  thinking: "models",
  models: "models",
  transport: "models",
  "http-idle-timeout": "models",
  usage: "integrations",
  "install-telemetry": "integrations",
  "skill-commands": "extensions",
  "tree-filter-mode": "extensions",
  "installed-extensions": "extensions",
  "extension-packages": "extensions",
  "default-project-trust": "permissions",
  "permission-add-rule": "permissions",
  warnings: "diagnostics",
  "terminal-progress": "diagnostics",
  "collapse-changelog": "advanced",
  "quiet-startup": "advanced",
  "clear-on-shrink": "advanced",
  "reset-onboarding": "advanced",
};

const CATEGORY_ALIASES: Readonly<Record<string, SettingsCategory>> = {
  profiles: "profiles",
  profile: "profiles",
  appearance: "appearance",
  theme: "appearance",
  interaction: "interaction",
  models: "models",
  model: "models",
  provider: "models",
  integrations: "integrations",
  extensions: "extensions",
  permissions: "permissions",
  permission: "permissions",
  diagnostics: "diagnostics",
  doctor: "diagnostics",
  advanced: "advanced",
};

export function settingsCategoryLabel(category: SettingsCategory): string {
  return CATEGORY_LABELS[category];
}

/** Categories remain visible even when a runtime contribution has no items. */
export function settingsCategories(): readonly SettingsCategory[] {
  return SETTINGS_CATEGORY_ORDER;
}

export function categorizeSetting(id: string): SettingsCategory {
  return CATEGORY_BY_SETTING[id] ?? "advanced";
}

/** Apply the stable category order without changing individual setting order. */
export function orderSettings(items: readonly SettingItem[]): SettingItem[] {
  return orderSettingsWithCategories(items);
}

/** Apply stable category order, including narrow host-owned extension routes. */
export function orderSettingsWithCategories(
  items: readonly SettingItem[],
  categoryById: ReadonlyMap<string, SettingsCategory> = new Map(),
): SettingItem[] {
  const entries = items.map((item, index) => ({
    item,
    index,
    category: categoryById.get(item.id) ?? categorizeSetting(item.id),
  }));
  const ordered = entries.reduce<typeof entries>((result, entry) => {
    const insertAt = result.findIndex((candidate) => {
      const categoryOrder =
        SETTINGS_CATEGORY_ORDER.indexOf(entry.category) -
        SETTINGS_CATEGORY_ORDER.indexOf(candidate.category);
      return categoryOrder < 0 || (categoryOrder === 0 && entry.index < candidate.index);
    });
    return insertAt === -1
      ? [...result, entry]
      : [...result.slice(0, insertAt), entry, ...result.slice(insertAt)];
  }, []);
  return ordered.map(({ item, category }) => ({
    ...item,
    group: settingsCategoryLabel(category),
    searchTerms: `${settingsCategoryLabel(category)} ${item.id}`,
  }));
}

/** Resolve command-compatible category and setting paths, e.g. `appearance/theme`. */
export function resolveSettingsDeepLink(value: string | undefined): SettingsDeepLink | undefined {
  const segments = value?.trim().toLowerCase().split(/[/:]/u).filter(Boolean) ?? [];
  if (segments.length === 0) return undefined;
  const [first, second] = segments;
  if (first === undefined) return undefined;
  if (second !== undefined && CATEGORY_ALIASES[first] !== undefined) {
    return { category: CATEGORY_ALIASES[first], settingId: second };
  }
  const category = CATEGORY_ALIASES[first];
  if (category !== undefined) return { category };
  if (CATEGORY_BY_SETTING[first] !== undefined)
    return { category: CATEGORY_BY_SETTING[first], settingId: first };
  return undefined;
}
