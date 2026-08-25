import { type RenderContext, truncateToWidth } from "@synthryn/sypi-tui";
import { boardShell, type SettingsPanel } from "../../../core/tui/index.ts";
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
  readonly categoryList: SettingsPanel;
  readonly focusPane: (focus: SettingsFocus) => void;
  readonly setSettingsViewport: (bodyRows: number, width: number) => void;
  readonly settingsContent: (width: number, context?: RenderContext) => string[];
  readonly paneContext: (context: RenderContext, focus: SettingsFocus) => RenderContext;
}): string[] {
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
  const renderBody = (_width: number, bodyRows: number, context?: RenderContext): string[] => {
    options.setSettingsViewport(bodyRows, contentWidth);
    const categories = options.categoryList.renderViewport(
      sidebarWidth,
      bodyRows,
      context === undefined ? undefined : options.paneContext(context, "categories"),
    );
    const settings = options.settingsContent(
      contentWidth,
      context === undefined
        ? undefined
        : options.paneContext(context.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER), "settings"),
    );
    return Array.from({ length: bodyRows }, (_, index) => {
      const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
      const right = settingsPaneLine(settings[index] ?? "", contentWidth, !inCategories);
      const border = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
      return `${left} ${border} ${right}`;
    });
  };
  return boardShell({
    title: theme.bold(theme.fg("accent", truncateToWidth("settings", options.width, ""))),
    header: (_width, context) => {
      publishRailRegions(
        context,
        0,
        sidebarWidth,
        contentWidth,
        () => options.focusPane("categories"),
        () => options.focusPane("settings"),
      );
      return [twoPaneLabelsRow(sidebarWidth, contentWidth, inCategories, options.categoryLabel)];
    },
    body: {
      render: (width, context) => renderBody(width, settingsViewportRows(), context),
      renderViewport: renderBody,
      invalidate: () => options.categoryList.invalidate(),
    },
    legend: () => ["", ...footer],
    placement: "full",
    childOwnership: "borrowed",
  }).renderViewport(options.width, settingsViewportRows(), options.context);
}
