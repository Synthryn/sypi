import { type SettingItem, visibleWidth } from "@synthryn/sypi-tui";
import { ICONS } from "../../../core/tui/statusline/hud-types.ts";
import type {
  SettingsBuiltinTab,
  SettingsTabContribution,
} from "../../../core/tui/settings-contributions.ts";
import type { SettingsCategory } from "./settings-catalog.ts";

const STATUSLINE_CATEGORY_ICONS: Readonly<Record<SettingsBuiltinTab, string>> = {
  profiles: ICONS.agent,
  "system-prompt": ICONS.context,
  appearance: ICONS.context,
  interaction: ICONS.follow,
  context: ICONS.context,
  tools: ICONS.follow,
  files: ICONS.context,
  shell: ICONS.egress,
  models: ICONS.openai,
  integrations: ICONS.egress,
  extensions: ICONS.ultra,
  permissions: ICONS.warning,
  diagnostics: ICONS.gauge,
  debug: ICONS.debug,
  advanced: ICONS.reset,
  agent: ICONS.agent,
};

const PORTABLE_CATEGORY_ICONS: Readonly<Record<SettingsBuiltinTab, string>> = {
  profiles: "@",
  "system-prompt": "~",
  appearance: "*",
  interaction: "=",
  context: "~",
  tools: ">",
  files: "/",
  shell: "$",
  models: "#",
  integrations: "+",
  extensions: "%",
  permissions: "!",
  diagnostics: "?",
  debug: "D",
  advanced: "~",
  agent: "&",
};

const CATEGORY_DESCRIPTIONS: Readonly<Record<SettingsBuiltinTab, string>> = {
  profiles: "switch model, permission, and context policy per task",
  "system-prompt": "inspect the exact live prompt and edit profile-owned instructions",
  appearance: "theme, glyphs, spacing, and inline media",
  interaction: "input, follow-ups, and response behavior",
  context: "compaction, branch summaries, and context pressure",
  tools: "skills, tree views, and tool-facing behavior",
  files: "session history and project file locations",
  shell: "shell path, command prefixes, and package commands",
  models: "find a provider, find a model, and set the thinking level",
  integrations: "network & transport, usage, custom model definitions, and external services",
  extensions: "skills and installed extension behavior",
  permissions: "trust and permission rules for project actions",
  diagnostics: "warnings, retries, progress, and health signals",
  debug: "probes, environment, providers, session state, and safe captures",
  advanced: "startup, reset, and file-system details",
  agent: "profile selection and all profile editing live inside the Profiles workspace",
};

export function categoryIconSet(
  tabs: readonly SettingsTabContribution[] = [],
): Readonly<Record<string, string>> {
  const icons: Record<string, string> =
    process.env["TERM"] === "dumb"
      ? { ...PORTABLE_CATEGORY_ICONS }
      : Object.fromEntries(
          Object.entries(STATUSLINE_CATEGORY_ICONS).map(([category, icon]) => [
            category,
            visibleWidth(icon) === 1
              ? icon
              : PORTABLE_CATEGORY_ICONS[category as SettingsBuiltinTab],
          ]),
        );
  for (const tab of tabs) {
    const icon: unknown = tab.icon === undefined ? ICONS.ultra : ICONS[tab.icon];
    icons[tab.id] =
      process.env["TERM"] === "dumb" || typeof icon !== "string" || visibleWidth(icon) !== 1
        ? "%"
        : icon;
  }
  return icons;
}

export function categoryDescription(
  category: SettingsCategory,
  tabs: ReadonlyMap<string, SettingsTabContribution> = new Map(),
): string {
  return (
    CATEGORY_DESCRIPTIONS[category as SettingsBuiltinTab] ??
    tabs.get(category)?.description ??
    "extension-owned settings and controls"
  );
}

export function formatSettingValue(item: SettingItem): string {
  if (item.currentValue === "") return "not set";
  if (item.currentValue.trim() === "") {
    const spaces = item.currentValue.length;
    return `${spaces} space${spaces === 1 ? "" : "s"}`;
  }
  if (item.values?.includes("true") && item.values.includes("false")) {
    if (item.currentValue === "true") return "on";
    if (item.currentValue === "false") return "off";
  }
  return item.currentValue;
}

export function settingAction(item: SettingItem): string {
  if (item.submenu !== undefined) return "enter open editor";
  if (item.values?.includes("true") && item.values.includes("false")) {
    return "enter toggle";
  }
  if (item.values !== undefined && item.values.length === 1) return "enter open";
  if (item.values !== undefined && item.values.length > 0) return "enter cycle";
  return "enter edit";
}

export function settingScope(item: SettingItem): string | undefined {
  if (item.id.startsWith("profile:")) return "active profile";
  if (item.id === "global-settings-document") return "global settings";
  if (item.id === "project-settings-document") return "trusted project settings";
  return undefined;
}
