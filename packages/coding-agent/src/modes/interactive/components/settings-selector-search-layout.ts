import { type RenderContext, type SelectList, truncateToWidth } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { categorizeSetting, type SettingsCategory } from "./settings-catalog.ts";
import type { SettingsSearchComponent } from "./settings-search.ts";
import { settingInspectorLines } from "./settings-selector-inspector.ts";
import {
  settingsPaneLine,
  settingsSearchFooterLines,
  settingsViewportRows,
} from "./settings-selector-layout.ts";
import {
  publishRailRegions,
  threePaneLabelsRow,
  twoPaneLabelsRow,
} from "./settings-selector-rail.ts";

export const SETTINGS_SIDEBAR_MIN_COLUMNS = 88;
export const SETTINGS_THREE_PANE_MIN_COLUMNS = 120;
export const SETTINGS_SIDEBAR_COLUMNS = 26;
export const SETTINGS_COLUMN_GUTTER = 3;

interface SettingsSearchLayoutOptions {
  readonly width: number;
  readonly context?: RenderContext;
  readonly search: SettingsSearchComponent;
  readonly categoryList: SelectList;
  readonly categoryById: ReadonlyMap<string, SettingsCategory>;
  readonly categoryIcons: Readonly<Record<string, string>>;
  readonly close: () => void;
  readonly focus: () => void;
}

export function renderSettingsSearch(options: SettingsSearchLayoutOptions): string[] {
  const { width, context, search, categoryList } = options;
  const viewportRows = settingsViewportRows();
  const footer = settingsSearchFooterLines(width);
  if (width < SETTINGS_SIDEBAR_MIN_COLUMNS) {
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth("settings · search", width, "…"))),
    ];
    const bodyRows = Math.max(1, viewportRows - header.length - footer.length);
    search.setMaxVisible(bodyRows);
    const results = search.render(width, context?.offset(header.length, 0));
    return [
      ...header,
      ...Array.from({ length: bodyRows }, (_, index) => results[index] ?? ""),
      ...footer,
    ];
  }
  if (width < SETTINGS_THREE_PANE_MIN_COLUMNS) {
    const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(20, Math.floor(width * 0.28)));
    const searchWidth = Math.max(20, width - sidebarWidth - SETTINGS_COLUMN_GUTTER);
    const header = [
      theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
      twoPaneLabelsRow(sidebarWidth, searchWidth, false, "search all settings"),
    ];
    publishRailRegions(
      context,
      header.length - 1,
      sidebarWidth,
      searchWidth,
      options.close,
      options.focus,
    );
    const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
    categoryList.setMaxVisible(bodyRows);
    search.setMaxVisible(bodyRows);
    const categories = categoryList.render(sidebarWidth);
    const results = search.render(
      searchWidth,
      context?.offset(header.length, sidebarWidth + SETTINGS_COLUMN_GUTTER),
    );
    const body = Array.from({ length: bodyRows }, (_, index) => {
      const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, false);
      const right = settingsPaneLine(results[index] ?? "", searchWidth, true);
      return `${left} ${theme.fg("borderMuted", "│")} ${right}`;
    });
    return [...header, ...body, "", ...footer];
  }
  return renderThreePaneSearch(options, viewportRows, footer);
}

function renderThreePaneSearch(
  options: SettingsSearchLayoutOptions,
  viewportRows: number,
  footer: readonly string[],
): string[] {
  const { width, context, search, categoryList } = options;
  const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(22, Math.floor(width * 0.22)));
  const detailWidth = Math.max(34, Math.floor(width * 0.34));
  const searchWidth = Math.max(24, width - sidebarWidth - detailWidth - SETTINGS_COLUMN_GUTTER * 2);
  const header = [
    theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
    threePaneLabelsRow(sidebarWidth, searchWidth, detailWidth, false, "search all settings"),
  ];
  publishRailRegions(
    context,
    header.length - 1,
    sidebarWidth,
    searchWidth,
    options.close,
    options.focus,
  );
  const bodyRows = Math.max(1, viewportRows - header.length - footer.length - 1);
  categoryList.setMaxVisible(bodyRows);
  search.setMaxVisible(bodyRows);
  const categories = categoryList.render(sidebarWidth);
  const results = search.render(
    searchWidth,
    context?.offset(header.length, sidebarWidth + SETTINGS_COLUMN_GUTTER),
  );
  const selected = search.getSelectedSetting();
  const category =
    selected === undefined
      ? undefined
      : (options.categoryById.get(selected.id) ?? categorizeSetting(selected.id));
  const details =
    selected === undefined || category === undefined
      ? []
      : settingInspectorLines({
          width: detailWidth,
          selected,
          categoryIcon: options.categoryIcons[category] ?? "?",
        });
  const body = Array.from({ length: bodyRows }, (_, index) => {
    const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, false);
    const middle = settingsPaneLine(results[index] ?? "", searchWidth, true);
    const right = settingsPaneLine(details[index] ?? "", detailWidth, true);
    return `${left} ${theme.fg("borderMuted", "│")} ${middle} ${theme.fg("borderAccent", "│")} ${right}`;
  });
  return [...header, ...body, "", ...footer];
}
