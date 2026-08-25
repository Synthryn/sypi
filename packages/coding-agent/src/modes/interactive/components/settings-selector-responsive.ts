import { type RenderContext, truncateToWidth } from "@synthryn/sypi-tui";
import { boardShell, type SettingsPanel } from "../../../core/tui/index.ts";
import type { ProfileWorkspaceComponent } from "./profile-workspace.ts";
import type { SettingsCategory } from "./settings-catalog.ts";
import {
  settingsFooterLines,
  settingsViewportRows,
  type SettingsFocus,
} from "./settings-selector-layout.ts";
import { theme } from "../theme/theme.ts";

export function renderProfileFocusPane(options: {
  readonly width: number;
  readonly context?: RenderContext;
  readonly focus: SettingsFocus;
  readonly activeCategory: SettingsCategory;
  readonly hasProfileWorkspace: boolean;
  readonly workspace: ProfileWorkspaceComponent | undefined;
}): string[] {
  const footer = settingsFooterLines({
    width: options.width,
    focus: options.focus,
    activeCategory: options.activeCategory,
    hasProfileWorkspace: options.hasProfileWorkspace,
    submenuOpen: false,
    contentOwnsFooter: options.width <= 20,
  });
  const renderBody = (width: number, bodyRows: number, context?: RenderContext): string[] => {
    options.workspace?.setMaxVisible(bodyRows);
    const content = options.workspace?.render(width, context) ?? [];
    return Array.from({ length: bodyRows }, (_, index) => content[index] ?? "");
  };
  return boardShell({
    title: theme.bold(theme.fg("accent", `settings · ${options.activeCategory}`)),
    body: {
      render: (width, context) => renderBody(width, settingsViewportRows(), context),
      renderViewport: renderBody,
      invalidate: () => options.workspace?.invalidate(),
    },
    legend: () => footer,
    placement: "full",
    childOwnership: "borrowed",
  }).renderViewport(options.width, settingsViewportRows(), options.context);
}

export function renderNarrowPane(options: {
  readonly width: number;
  readonly context?: RenderContext;
  readonly focus: SettingsFocus;
  readonly activeCategory: SettingsCategory;
  readonly categoryLabel: string;
  readonly hasProfileWorkspace: boolean;
  readonly submenuOpen: boolean;
  readonly contentOwnsFooter: boolean;
  readonly categoryList: SettingsPanel;
  readonly setSettingsViewport: (
    bodyRows: number,
    width: number,
    reserveInspector: boolean,
  ) => void;
  readonly settingsContent: (width: number, context?: RenderContext) => string[];
  readonly paneContext: (context: RenderContext, focus: SettingsFocus) => RenderContext;
}): string[] {
  const inCategories = options.focus === "categories";
  const title = inCategories ? "settings · categories" : `settings · ${options.categoryLabel}`;
  const footer = settingsFooterLines({
    width: options.width,
    focus: options.focus,
    activeCategory: options.activeCategory,
    hasProfileWorkspace: options.hasProfileWorkspace,
    submenuOpen: options.submenuOpen,
    contentOwnsFooter: options.contentOwnsFooter,
  });
  const renderBody = (width: number, bodyRows: number, context?: RenderContext): string[] => {
    options.setSettingsViewport(bodyRows, width, !inCategories);
    const contentContext =
      context === undefined
        ? undefined
        : options.paneContext(context, inCategories ? "categories" : "settings");
    const lines = inCategories
      ? options.categoryList.renderViewport(width, bodyRows, contentContext)
      : options.settingsContent(width, contentContext);
    return Array.from({ length: bodyRows }, (_, index) => lines[index] ?? "");
  };
  return boardShell({
    title: theme.bold(theme.fg("accent", truncateToWidth(title, options.width, "…"))),
    body: {
      render: (width, context) => renderBody(width, settingsViewportRows(), context),
      renderViewport: renderBody,
      invalidate: () => options.categoryList.invalidate(),
    },
    legend: () => footer,
    placement: "full",
    childOwnership: "borrowed",
  }).renderViewport(options.width, settingsViewportRows(), options.context);
}
