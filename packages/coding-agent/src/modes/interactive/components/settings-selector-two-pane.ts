import { type RenderContext, type SelectList, truncateToWidth } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import {
  settingsFooterLines,
  settingsPaneLine,
  settingsViewportRows,
  type SettingsFocus,
} from "./settings-selector-layout.ts";
import { publishRailRegions, twoPaneLabelsRow } from "./settings-selector-rail.ts";
import {
  SETTINGS_COLUMN_GUTTER,
  SETTINGS_SIDEBAR_COLUMNS,
} from "./settings-selector-search-layout.ts";

export function renderSettingsTwoPane(options: {
  readonly width: number;
  readonly context?: RenderContext;
  readonly focus: SettingsFocus;
  readonly activeCategory: SettingsCategory;
  readonly categoryLabel: string;
  readonly hasProfileWorkspace: boolean;
  readonly submenuOpen: boolean;
  readonly contentOwnsFooter: boolean;
  readonly categoryList: SelectList;
  readonly focusPane: (focus: SettingsFocus) => void;
  readonly setSettingsViewport: (bodyRows: number, width: number) => void;
  readonly settingsContent: (width: number, context?: RenderContext) => string[];
  readonly paneContext: (context: RenderContext, focus: SettingsFocus) => RenderContext;
}): string[] {
  const viewportRows = settingsViewportRows();
  const sidebarWidth = Math.min(
    SETTINGS_SIDEBAR_COLUMNS,
    Math.max(20, Math.floor(options.width * 0.28)),
  );
  const contentWidth = Math.max(20, options.width - sidebarWidth - SETTINGS_COLUMN_GUTTER);
  const inCategories = options.focus === "categories";
  const footer = settingsFooterLines({
    width: options.width,
    focus: options.focus,
    activeCategory: options.activeCategory,
    hasProfileWorkspace: options.hasProfileWorkspace,
    submenuOpen: options.submenuOpen,
    contentOwnsFooter: options.contentOwnsFooter,
  });
  const header = [
    theme.bold(theme.fg("accent", truncateToWidth("settings", options.width, ""))),
    twoPaneLabelsRow(sidebarWidth, contentWidth, inCategories, options.categoryLabel),
  ];
  publishRailRegions(
    options.context,
    header.length - 1,
    sidebarWidth,
    contentWidth,
    () => options.focusPane("categories"),
    () => options.focusPane("settings"),
  );
  const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
  options.setSettingsViewport(bodyRows, contentWidth);
  options.categoryList.setMaxVisible(bodyRows);
  const categories = options.categoryList.render(
    sidebarWidth,
    options.context === undefined
      ? undefined
      : options.paneContext(options.context.offset(header.length, 0), "categories"),
  );
  const settings = options.settingsContent(
    contentWidth,
    options.context === undefined
      ? undefined
      : options.paneContext(options.context.offset(header.length, sidebarWidth + 3), "settings"),
  );
  const body: string[] = [];
  for (let index = 0; index < bodyRows; index += 1) {
    const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
    const right = settingsPaneLine(settings[index] ?? "", contentWidth, !inCategories);
    const border = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
    body.push(`${left} ${border} ${right}`);
  }
  return [...header, ...body, "", ...footer];
}
