import type { SettingItem } from "@synthryn/sypi-tui";
import type {
  SettingsBuiltinTab,
  SettingsTabContribution,
  SettingsTabId,
} from "../../../core/tui/settings-contributions.ts";

export type SettingsCategory = SettingsTabId;

export interface SettingsDeepLink {
  readonly category: SettingsCategory;
  readonly settingId?: string;
}

export interface SettingsRouteCandidate {
  readonly id: string;
  readonly route: string;
  readonly label: string;
  readonly category: SettingsCategory;
  readonly group: string;
}

export const SETTINGS_CATEGORY_ORDER: readonly SettingsBuiltinTab[] = [
  "profiles",
  "models",
  "appearance",
  "interaction",
  "context",
  "tools",
  "files",
  "shell",
  "integrations",
  "extensions",
  "permissions",
  "diagnostics",
  "advanced",
  "debug",
];

const CATEGORY_LABELS: Readonly<Record<SettingsBuiltinTab, string>> = {
  profiles: "profiles",
  appearance: "appearance",
  interaction: "interaction",
  context: "context",
  tools: "tools",
  files: "files",
  shell: "shell & commands",
  models: "models & providers",
  integrations: "integrations",
  extensions: "extensions",
  permissions: "permissions",
  diagnostics: "diagnostics",
  debug: "debug",
  advanced: "advanced",
  agent: "profile controls",
};

const CATEGORY_BY_SETTING: Readonly<Record<string, SettingsCategory>> = {
  profiles: "profiles",
  theme: "appearance",
  "theme-packages": "appearance",
  motion: "appearance",
  presentation: "appearance",
  "statusline-order": "appearance",
  "show-images": "appearance",
  "image-width-cells": "appearance",
  "auto-resize-images": "appearance",
  "block-images": "appearance",
  "editor-padding": "appearance",
  "composer-placeholder": "interaction",
  "output-padding": "appearance",
  "show-hardware-cursor": "interaction",
  "autocomplete-max-visible": "interaction",
  "composer-history-limit": "interaction",
  "steering-mode": "interaction",
  "follow-up-mode": "interaction",
  "working-indicator": "interaction",
  "working-status": "interaction",
  "tool-execution-mode": "tools",
  "hide-thinking": "interaction",
  "tool-output-expanded": "interaction",
  "cache-miss-notices": "interaction",
  "double-escape-action": "interaction",
  "external-editor": "interaction",
  "update-check": "interaction",
  "star-invite": "advanced",
  "branch-summary": "context",
  autocompact: "context",
  "compaction-reserve": "context",
  "compaction-keep-recent": "context",
  "branch-summary-skip-prompt": "context",
  "branch-summary-reserve": "context",
  thinking: "models",
  models: "models",
  transport: "integrations",
  "http-idle-timeout": "integrations",
  "thinking-budgets": "context",
  "budget-minimal": "context",
  "budget-low": "context",
  "budget-medium": "context",
  "budget-high": "context",
  usage: "integrations",
  "model-catalog": "integrations",
  "install-telemetry": "integrations",
  "http-proxy": "integrations",
  "websocket-timeout": "integrations",
  "skill-commands": "tools",
  "discovery-enabled": "tools",
  "discovery-untrusted": "tools",
  "tree-filter-mode": "tools",
  "skills-paths": "tools",
  "prompts-paths": "tools",
  "themes-paths": "appearance",
  "installed-extensions": "extensions",
  "extension-packages": "extensions",
  "default-project-trust": "permissions",
  "permission-add-rule": "permissions",
  "warning-anthropic-extra-usage": "diagnostics",
  warnings: "diagnostics",
  "terminal-progress": "diagnostics",
  analytics: "diagnostics",
  telemetry: "diagnostics",
  "retry-enabled": "diagnostics",
  "retry-max-retries": "diagnostics",
  "retry-base-delay": "diagnostics",
  "retry-failover-models": "diagnostics",
  "retry-provider-timeout": "diagnostics",
  "retry-provider-retries": "diagnostics",
  "retry-provider-max-delay": "diagnostics",
  retry: "diagnostics",
  "debug-log": "debug",
  "debug-copy-safe-report": "debug",
  "debug-environment": "debug",
  "debug-runtime": "debug",
  "debug-usage": "debug",
  "debug-context": "debug",
  "debug-tool-results": "debug",
  "debug-session-storage": "debug",
  "debug-resources": "debug",
  "debug-extensions": "debug",
  "debug-permissions": "debug",
  "debug-audit": "debug",
  "debug-network": "debug",
  "debug-subagents": "debug",
  "debug-lifecycle": "debug",
  "debug-recovery": "debug",
  "debug-health": "debug",
  "debug-trace": "debug",
  "debug-provenance": "debug",
  "debug-terminal": "debug",
  "debug-render": "debug",
  "debug-session": "debug",
  "debug-providers": "debug",
  "debug-paths": "debug",
  "debug-tools": "debug",
  "debug-diagnostics": "debug",
  "debug-performance": "debug",
  "debug-mode": "advanced",
  "collapse-changelog": "advanced",
  "quiet-startup": "advanced",
  "clear-on-shrink": "advanced",
  "reset-onboarding": "advanced",
  "reset-to-defaults": "advanced",
  shell: "shell",
  "shell-path": "shell",
  "shell-command-prefix": "shell",
  "npm-command": "shell",
  "session-dir": "files",
  "code-block-indent": "appearance",
};

const GROUP_BY_SETTING: Readonly<Record<string, string>> = {
  profiles: "active profile",
  theme: "theme & display",
  "theme-packages": "theme & display",
  motion: "motion",
  presentation: "theme & display",
  "statusline-order": "statusline",
  "show-images": "images",
  "image-width-cells": "images",
  "auto-resize-images": "images",
  "block-images": "images",
  "editor-padding": "layout",
  "output-padding": "layout",
  "code-block-indent": "layout",
  "show-hardware-cursor": "input",
  "autocomplete-max-visible": "input",
  "composer-history-limit": "input",
  "double-escape-action": "input",
  "external-editor": "input",
  "steering-mode": "agent interaction",
  "working-indicator": "agent interaction",
  "working-status": "agent interaction",
  "tool-execution-mode": "execution",
  "follow-up-mode": "agent interaction",
  "hide-thinking": "response display",
  "tool-output-expanded": "response display",
  "cache-miss-notices": "response display",
  autocompact: "compaction",
  "compaction-reserve": "compaction",
  "compaction-keep-recent": "compaction",
  "branch-summary": "branch context",
  "branch-summary-skip-prompt": "branch context",
  "branch-summary-reserve": "branch context",
  thinking: "thinking",
  "thinking-budgets": "context & compaction",
  "budget-minimal": "thinking budgets",
  "budget-low": "thinking budgets",
  "budget-medium": "thinking budgets",
  "budget-high": "thinking budgets",
  models: "provider & model",
  transport: "network & transport",
  "http-idle-timeout": "network & transport",
  usage: "usage",
  "model-catalog": "provider definitions",
  "install-telemetry": "privacy & telemetry",
  analytics: "privacy & telemetry",
  telemetry: "privacy & telemetry",
  "http-proxy": "network & transport",
  "websocket-timeout": "network & transport",
  "skill-commands": "skill tooling",
  "discovery-enabled": "resource discovery",
  "discovery-untrusted": "resource discovery",
  "tree-filter-mode": "tree & context",
  "skills-paths": "resource paths",
  "prompts-paths": "resource paths",
  "themes-paths": "resource paths",
  "installed-extensions": "extension registry",
  "extension-packages": "extension registry",
  "default-project-trust": "trust rules",
  warnings: "notifications",
  "warning-anthropic-extra-usage": "notifications",
  "terminal-progress": "terminal",
  "retry-enabled": "resilience",
  "retry-max-retries": "resilience",
  "retry-base-delay": "resilience",
  "retry-failover-models": "resilience",
  "retry-provider-timeout": "resilience",
  "retry-provider-retries": "resilience",
  "retry-provider-max-delay": "resilience",
  retry: "resilience",
  "debug-log": "debug capture",
  "debug-copy-safe-report": "debug capture",
  "debug-environment": "environment",
  "debug-runtime": "overview",
  "debug-usage": "usage",
  "debug-context": "context",
  "debug-tool-results": "tool results",
  "debug-session-storage": "session storage",
  "debug-resources": "resources",
  "debug-extensions": "extensions",
  "debug-permissions": "permissions",
  "debug-audit": "audit",
  "debug-network": "network",
  "debug-subagents": "subagents",
  "debug-lifecycle": "lifecycle",
  "debug-recovery": "recovery",
  "debug-health": "health",
  "debug-trace": "trace",
  "debug-provenance": "configuration",
  "debug-terminal": "terminal",
  "debug-render": "terminal",
  "debug-session": "session",
  "debug-providers": "providers",
  "debug-paths": "paths",
  "debug-tools": "tools",
  "debug-diagnostics": "startup",
  "debug-performance": "performance",
  "debug-mode": "debug & instrumentation",
  "update-check": "startup & updates",
  "star-invite": "startup & updates",
  "collapse-changelog": "startup & updates",
  "quiet-startup": "startup & updates",
  "clear-on-shrink": "terminal",
  shell: "command execution",
  "shell-path": "command execution",
  "shell-command-prefix": "command execution",
  "npm-command": "package commands",
  "session-dir": "session storage",
  "reset-onboarding": "reset & recovery",
  "reset-to-defaults": "reset & recovery",
};

/** Legacy aliases route profile commands to the single Profiles workspace. */

const CATEGORY_ALIASES: Readonly<Record<string, SettingsCategory>> = {
  profiles: "profiles",
  profile: "profiles",
  appearance: "appearance",
  theme: "appearance",
  interaction: "interaction",
  context: "context",
  tool: "tools",
  tools: "tools",
  file: "files",
  files: "files",
  shell: "shell",
  command: "shell",
  models: "models",
  model: "models",
  provider: "models",
  integrations: "integrations",
  extensions: "extensions",
  permissions: "permissions",
  permission: "permissions",
  diagnostics: "diagnostics",
  doctor: "diagnostics",
  debug: "debug",
  advanced: "advanced",
  agent: "profiles",
  behavior: "profiles",
};

export function settingsCategoryLabel(
  category: SettingsCategory,
  tabs: ReadonlyMap<string, SettingsTabContribution> = new Map(),
): string {
  const coreLabel = CATEGORY_LABELS[category as SettingsBuiltinTab];
  if (coreLabel !== undefined) return coreLabel;
  return tabs.get(category)?.label ?? category.replace(/^extension-/u, "");
}

/** Debug stays last so diagnostic controls never get lost among extensions. */
export function settingsCategories(
  tabs: readonly SettingsTabContribution[] = [],
): readonly SettingsCategory[] {
  return [
    ...SETTINGS_CATEGORY_ORDER.filter((category) => category !== "debug"),
    ...tabs
      .map((tab, index) => ({ tab, index }))
      .toSorted(
        (left, right) =>
          (left.tab.order ?? Number.MAX_SAFE_INTEGER) -
            (right.tab.order ?? Number.MAX_SAFE_INTEGER) || left.index - right.index,
      )
      .map(({ tab }) => tab.id),
    "debug",
  ];
}

export function categorizeSetting(id: string): SettingsCategory {
  if (id.startsWith("permission-")) return "permissions";
  if (id.startsWith("profile:")) return profileSettingCategory(id);
  return CATEGORY_BY_SETTING[id] ?? "advanced";
}

export function profileSettingCategory(id: string): SettingsCategory {
  return id.startsWith("profile:") ? "agent" : "advanced";
}

/** Stable Settings routes for command-palette search without constructing the Settings board. */
export function settingsRouteCandidates(includeDebug = false): readonly SettingsRouteCandidate[] {
  return Object.entries(CATEGORY_BY_SETTING).flatMap(([id, category]) => {
    if (!includeDebug && category === "debug") return [];
    return [
      {
        id,
        route: id === category ? category : `${category}/${id}`,
        label: id.replaceAll("-", " "),
        category,
        group: GROUP_BY_SETTING[id] ?? settingsCategoryLabel(category),
      },
    ];
  });
}

function settingsGroup(
  id: string,
  category: SettingsCategory,
  tabs: ReadonlyMap<string, SettingsTabContribution>,
): string {
  if (category === "permissions" || id.startsWith("permission-")) return "trust rules";
  return GROUP_BY_SETTING[id] ?? settingsCategoryLabel(category, tabs);
}

/** Apply the stable category order, including narrow host-owned extension routes.
 * Order inside a category is the caller's array order. */
export function orderSettingsWithCategories(
  items: readonly SettingItem[],
  categoryById: ReadonlyMap<string, SettingsCategory> = new Map(),
  tabs: ReadonlyMap<string, SettingsTabContribution> = new Map(),
): SettingItem[] {
  const entries = items.map((item, index) => ({
    item,
    index,
    category: categoryById.get(item.id) ?? categorizeSetting(item.id),
  }));
  const categories = settingsCategories([...tabs.values()]);
  const ordered = entries.reduce<typeof entries>((result, entry) => {
    const insertAt = result.findIndex((candidate) => {
      const categoryOrder =
        categories.indexOf(entry.category) - categories.indexOf(candidate.category);
      return categoryOrder < 0 || (categoryOrder === 0 && entry.index < candidate.index);
    });
    return insertAt === -1
      ? [...result, entry]
      : [...result.slice(0, insertAt), entry, ...result.slice(insertAt)];
  }, []);
  return ordered.map(({ item, category }) => ({
    ...item,
    group: item.group ?? settingsGroup(item.id, category, tabs),
    searchTerms: [
      settingsCategoryLabel(category, tabs),
      settingsGroup(item.id, category, tabs),
      item.id,
      item.searchTerms,
    ]
      .filter((term): term is string => term !== undefined && term.length > 0)
      .join(" "),
  }));
}

/** Resolve command-compatible category and setting paths, e.g. `appearance/theme`. */
export function resolveSettingsDeepLink(
  value: string | undefined,
  tabs: ReadonlySet<string> = new Set(),
): SettingsDeepLink | undefined {
  const segments = value?.trim().toLowerCase().split(/[/:]/u).filter(Boolean) ?? [];
  if (segments.length === 0) return undefined;
  const [first, second] = segments;
  if (first === undefined) return undefined;
  if ((first === "profile" || first === "profiles") && second !== undefined) {
    return { category: "profiles", settingId: `profile:${second}` };
  }
  if (first === "system-prompt") {
    const path = second === "append" ? "prompt.append" : "prompt.custom";
    return { category: "profiles", settingId: `profile:${path}` };
  }
  if (second !== undefined && CATEGORY_ALIASES[first] !== undefined) {
    return {
      category: CATEGORY_BY_SETTING[second] ?? CATEGORY_ALIASES[first],
      settingId: second,
    };
  }
  const category = CATEGORY_ALIASES[first];
  if (category !== undefined) return { category };
  if (tabs.has(first)) {
    return {
      category: first as SettingsCategory,
      ...(second === undefined ? {} : { settingId: second }),
    };
  }
  if (CATEGORY_BY_SETTING[first] !== undefined)
    return { category: CATEGORY_BY_SETTING[first], settingId: first };
  return undefined;
}
