import {
  truncateToWidth,
  type PointerIntent,
  type RenderContext,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { padVisible } from "./profile-inspector.ts";

export function twoPaneLabelsRow(
  sidebarWidth: number,
  contentWidth: number,
  inCategories: boolean,
  categoryLabel: string,
): string {
  const categoriesLabel = railLabel("categories", sidebarWidth, inCategories);
  const contentLabel = railLabel(categoryLabel, contentWidth, !inCategories);
  return `${padVisible(categoriesLabel, sidebarWidth)} ${theme.fg("borderMuted", "┬")} ${padVisible(contentLabel, contentWidth)}`;
}

export function threePaneLabelsRow(
  sidebarWidth: number,
  settingsWidth: number,
  detailWidth: number,
  inCategories: boolean,
  categoryLabel: string,
): string {
  const categoriesLabel = railLabel("categories", sidebarWidth, inCategories);
  const settingsLabel = railLabel(categoryLabel, settingsWidth, !inCategories);
  const detailLabel = railLabel("details", detailWidth, false);
  const separator = theme.fg("borderMuted", "┬");
  return `${padVisible(categoriesLabel, sidebarWidth)} ${separator} ${padVisible(settingsLabel, settingsWidth)} ${separator} ${padVisible(detailLabel, detailWidth)}`;
}

export function publishRailRegions(
  context: RenderContext | undefined,
  row: number,
  sidebarWidth: number,
  contentWidth: number,
  onCategoriesFocus: () => void,
  onContentFocus: () => void,
): void {
  if (context === undefined) return;
  context.publish({
    id: "settings-nav-categories",
    column: 0,
    row,
    width: sidebarWidth,
    height: 1,
    clickOnly: true,
    handlePointer: (intent: PointerIntent) => {
      if (intent.kind !== "dismiss") onCategoriesFocus();
    },
  });
  context.publish({
    id: "settings-nav-content",
    column: sidebarWidth + 3,
    row,
    width: contentWidth,
    height: 1,
    clickOnly: true,
    handlePointer: (intent: PointerIntent) => {
      if (intent.kind !== "dismiss") onContentFocus();
    },
  });
}

function railLabel(label: string, width: number, active: boolean): string {
  const prefix = active ? "[ " : "  ";
  const suffix = active ? " ]" : "  ";
  const labelWidth = Math.max(1, width - visibleWidth(prefix) - visibleWidth(suffix));
  const text = `${prefix}${truncateToWidth(label, labelWidth, "…")}${suffix}`;
  return active ? theme.bold(theme.fg("accent", text)) : theme.fg("dim", text);
}
