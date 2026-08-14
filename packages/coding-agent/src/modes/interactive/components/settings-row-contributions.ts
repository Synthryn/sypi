import type { SettingItem } from "@synthryn/sypi-tui";
import type { SettingsContribution } from "../../../core/tui/settings-contributions.ts";

function normalizeContributionValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function settingsDocumentSummary(document: Readonly<Record<string, unknown>>): string {
  const count = Object.keys(document).length;
  return `${count} key${count === 1 ? "" : "s"}`;
}

export function appendContributionRows(
  items: SettingItem[],
  contributions: ReadonlyMap<string, SettingsContribution>,
): void {
  for (const contribution of contributions.values()) {
    const currentValue = normalizeContributionValue(contribution.currentValue);
    items.push({
      id: contribution.id,
      label: contribution.label,
      description: contribution.description,
      currentValue,
      values: contribution.values === undefined ? [currentValue] : [...contribution.values],
      ...(contribution.group === undefined ? {} : { group: contribution.group }),
    });
  }
}
