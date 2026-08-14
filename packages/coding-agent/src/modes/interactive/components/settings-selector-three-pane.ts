import { boardShell, type SettingsPanel } from "../../../core/tui/index.ts";
import { truncateToWidth, type RenderContext } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import {
  publishRailRegions,
  threePaneLabelsRow,
  twoPaneLabelsRow,
} from "./settings-selector-rail.ts";
import {
  settingsFooterLines,
  settingsPaneLine,
  settingsViewportRows,
  type SettingsFocus,
} from "./settings-selector-layout.ts";
import {
  SETTINGS_COLUMN_GUTTER,
  SETTINGS_SIDEBAR_COLUMNS,
} from "./settings-selector-search-layout.ts";

export interface SettingsThreePaneOptions {
  readonly width: number;
  readonly context?: RenderContext;
  readonly focus: SettingsFocus;
  readonly activeCategory: SettingsCategory;
  readonly categoryLabel: string;
  readonly hasProfileWorkspace: boolean;
  readonly submenuOpen: boolean;
  readonly contentOwnsFooter: boolean;
  readonly fullMainPane: boolean;
  readonly categoryList: SettingsPanel;
  readonly settingsList: SettingsPanel;
  readonly settingsContent: (
    width: number,
    context?: RenderContext,
    includeInspector?: boolean,
  ) => string[];
  readonly inspectorLines: (width: number) => string[];
  readonly setSettingsViewport: (
    bodyRows: number,
    width: number,
    reserveInspector: boolean,
  ) => void;
  readonly paneContext: (context: RenderContext, focus: SettingsFocus) => RenderContext;
  readonly setFocus: (focus: SettingsFocus) => void;
  readonly invalidateDirectContent: () => void;
}

export function renderSettingsThreePane(options: SettingsThreePaneOptions): string[] {
  const {
    width,
    context,
    focus,
    activeCategory,
    categoryLabel,
    hasProfileWorkspace,
    submenuOpen,
    contentOwnsFooter,
    fullMainPane,
    categoryList,
    settingsList,
    settingsContent,
    inspectorLines,
    setSettingsViewport,
    paneContext,
    setFocus,
    invalidateDirectContent,
  } = options;
  const sidebarWidth = Math.min(SETTINGS_SIDEBAR_COLUMNS, Math.max(22, Math.floor(width * 0.22)));
  const detailWidth = Math.max(34, Math.floor(width * 0.34));
  const settingsWidth = Math.max(
    24,
    width - sidebarWidth - detailWidth - SETTINGS_COLUMN_GUTTER * 2,
  );
  const inCategories = focus === "categories";
  const footer = settingsFooterLines({
    width,
    focus,
    activeCategory,
    hasProfileWorkspace,
    submenuOpen,
    contentOwnsFooter,
  });
  const renderBody = (
    _bodyWidth: number,
    bodyRows: number,
    bodyContext?: RenderContext,
  ): string[] => {
    const categories = categoryList.renderViewport(
      sidebarWidth,
      bodyRows,
      bodyContext === undefined ? undefined : paneContext(bodyContext, "categories"),
    );
    if (fullMainPane) {
      const mainWidth = width - sidebarWidth - SETTINGS_COLUMN_GUTTER;
      setSettingsViewport(bodyRows, mainWidth, false);
      const main = settingsContent(
        mainWidth,
        bodyContext === undefined
          ? undefined
          : paneContext(bodyContext.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER), "settings"),
        false,
      );
      return Array.from({ length: bodyRows }, (_, index) => {
        const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
        const right = settingsPaneLine(main[index] ?? "", mainWidth, !inCategories);
        const border = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
        return `${left} ${border} ${right}`;
      });
    }

    setSettingsViewport(bodyRows, settingsWidth, false);
    const settings = settingsList.renderViewport(
      settingsWidth,
      bodyRows,
      bodyContext === undefined
        ? undefined
        : paneContext(bodyContext.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER), "settings"),
    );
    const details = inspectorLines(detailWidth);
    bodyContext
      ?.offset(0, sidebarWidth + SETTINGS_COLUMN_GUTTER + settingsWidth + SETTINGS_COLUMN_GUTTER)
      .publish({
        id: "settings-inspector",
        column: 0,
        row: 0,
        width: detailWidth,
        height: bodyRows,
        clickOnly: true,
        handlePointer: (intent) => {
          if (intent.kind !== "dismiss") setFocus("settings");
        },
      });
    return Array.from({ length: bodyRows }, (_, index) => {
      const left = settingsPaneLine(categories[index] ?? "", sidebarWidth, inCategories);
      const middle = settingsPaneLine(settings[index] ?? "", settingsWidth, !inCategories);
      const right = settingsPaneLine(details[index] ?? "", detailWidth, !inCategories);
      const leftBorder = theme.fg(inCategories ? "borderAccent" : "borderMuted", "│");
      const rightBorder = theme.fg(inCategories ? "borderMuted" : "borderAccent", "│");
      return `${left} ${leftBorder} ${middle} ${rightBorder} ${right}`;
    });
  };
  return boardShell({
    title: theme.bold(theme.fg("accent", truncateToWidth("settings", width, ""))),
    header: (_headerWidth, headerContext) => {
      publishRailRegions(
        headerContext,
        0,
        sidebarWidth,
        fullMainPane ? width - sidebarWidth - SETTINGS_COLUMN_GUTTER : settingsWidth,
        () => setFocus("categories"),
        () => setFocus("settings"),
      );
      return [
        fullMainPane
          ? twoPaneLabelsRow(
              sidebarWidth,
              width - sidebarWidth - SETTINGS_COLUMN_GUTTER,
              inCategories,
              categoryLabel,
            )
          : threePaneLabelsRow(
              sidebarWidth,
              settingsWidth,
              detailWidth,
              inCategories,
              categoryLabel,
            ),
      ];
    },
    body: {
      render: (bodyWidth, bodyContext) =>
        renderBody(bodyWidth, settingsViewportRows(), bodyContext),
      renderViewport: renderBody,
      invalidate: () => {
        categoryList.invalidate();
        settingsList.invalidate();
        invalidateDirectContent();
      },
    },
    legend: () => ["", ...footer],
    placement: "full",
    childOwnership: "borrowed",
  }).renderViewport(width, settingsViewportRows(), context);
}
