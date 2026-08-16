import { type SettingItem, truncateToWidth, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import {
  categoryDescription,
  formatSettingValue,
  settingAction,
  settingScope,
} from "./settings-selector-presentation.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import type { SettingsTabContribution } from "../../../core/tui/settings-contributions.ts";
import { theme } from "../theme/theme.ts";
import type { SettingsFocus } from "./settings-selector-layout.ts";

export function settingInspectorLines(options: {
  readonly width: number;
  readonly selected: SettingItem | undefined;
  readonly categoryIcon: string;
}): string[] {
  const { selected } = options;
  if (selected === undefined) return [];
  const safeWidth = Math.max(1, Math.floor(options.width));
  const description = selected.description ?? "no additional details";
  const descriptionLines = wrapTextWithAnsi(description, Math.max(1, safeWidth - 2)).map((line) =>
    truncateToWidth(theme.fg("dim", `  ${line}`), safeWidth, "…"),
  );
  const scope = settingScope(selected);
  return [
    theme.fg("borderMuted", "─".repeat(safeWidth)),
    truncateToWidth(
      theme.bold(theme.fg("accent", `${options.categoryIcon} ${selected.label}`)),
      safeWidth,
      "…",
    ),
    truncateToWidth(theme.fg("muted", `current  ${formatSettingValue(selected)}`), safeWidth, "…"),
    ...(scope === undefined ? [] : [theme.fg("muted", `scope    ${scope}`)]),
    "",
    ...descriptionLines,
    "",
    truncateToWidth(theme.fg("dim", `action   ${settingAction(selected)}`), safeWidth, "…"),
  ];
}

export function categoryInspectorLines(options: {
  readonly width: number;
  readonly count: number;
  readonly label: string;
  readonly category: SettingsCategory;
  readonly settingsTabMap: ReadonlyMap<string, SettingsTabContribution>;
}): string[] {
  const safeWidth = Math.max(1, Math.floor(options.width));
  const descriptionLines = wrapTextWithAnsi(
    categoryDescription(options.category, options.settingsTabMap),
    Math.max(1, safeWidth - 2),
  ).map((line) => truncateToWidth(theme.fg("dim", `  ${line}`), safeWidth, "…"));
  return [
    theme.fg("borderMuted", "─".repeat(safeWidth)),
    truncateToWidth(theme.bold(theme.fg("accent", options.label)), safeWidth, "…"),
    theme.fg("muted", `${options.count} setting${options.count === 1 ? "" : "s"}`),
    "",
    ...descriptionLines,
    "",
    truncateToWidth(theme.fg("dim", "action   enter/click open category"), safeWidth, "…"),
  ];
}

export function settingsWorkspaceInspectorLines(options: {
  readonly width: number;
  readonly focus: SettingsFocus;
  readonly submenuOpen: boolean;
  readonly selectedId: string | undefined;
  readonly items: readonly SettingItem[];
  readonly categoryIcon: string;
  readonly count: number;
  readonly label: string;
  readonly category: SettingsCategory;
  readonly settingsTabMap: ReadonlyMap<string, SettingsTabContribution>;
}): string[] {
  if (options.submenuOpen) return [];
  if (options.focus === "categories") {
    return categoryInspectorLines(options);
  }
  const selected = options.items.find((item) => item.id === options.selectedId);
  return settingInspectorLines({
    width: options.width,
    selected,
    categoryIcon: options.categoryIcon,
  });
}
