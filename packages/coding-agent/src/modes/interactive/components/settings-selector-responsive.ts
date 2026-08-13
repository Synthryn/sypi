import { type RenderContext, type SelectList, truncateToWidth } from "@synthryn/sypi-tui";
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
  const viewportRows = settingsViewportRows();
  const footer = settingsFooterLines({
    width: options.width,
    focus: options.focus,
    activeCategory: options.activeCategory,
    hasProfileWorkspace: options.hasProfileWorkspace,
    submenuOpen: false,
  });
  const header = [theme.bold(theme.fg("accent", `settings · ${options.activeCategory}`))];
  const bodyRows = Math.max(1, viewportRows - header.length - footer.length);
  options.workspace?.setMaxVisible(bodyRows);
  const content =
    options.workspace?.render(options.width, options.context?.offset(header.length, 0)) ?? [];
  return [
    ...header,
    ...Array.from({ length: bodyRows }, (_, index) => content[index] ?? ""),
    ...footer,
  ];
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
  readonly categoryList: SelectList;
  readonly setSettingsViewport: (
    bodyRows: number,
    width: number,
    reserveInspector: boolean,
  ) => void;
  readonly settingsContent: (width: number, context?: RenderContext) => string[];
  readonly paneContext: (context: RenderContext, focus: SettingsFocus) => RenderContext;
}): string[] {
  const viewportRows = settingsViewportRows();
  const inCategories = options.focus === "categories";
  const title = inCategories ? "settings · categories" : `settings · ${options.categoryLabel}`;
  const header = [theme.bold(theme.fg("accent", truncateToWidth(title, options.width, "…")))];
  const footer = settingsFooterLines({
    width: options.width,
    focus: options.focus,
    activeCategory: options.activeCategory,
    hasProfileWorkspace: options.hasProfileWorkspace,
    submenuOpen: options.submenuOpen,
    contentOwnsFooter: options.contentOwnsFooter,
  });
  const bodyRows = Math.max(1, viewportRows - header.length - footer.length);
  options.setSettingsViewport(bodyRows, options.width, !inCategories);
  options.categoryList.setMaxVisible(bodyRows);
  const contentContext =
    options.context === undefined
      ? undefined
      : options.paneContext(
          options.context.offset(header.length, 0),
          inCategories ? "categories" : "settings",
        );
  const lines = inCategories
    ? options.categoryList.render(options.width, contentContext)
    : options.settingsContent(options.width, contentContext);
  return [
    ...header,
    ...Array.from({ length: bodyRows }, (_, index) => lines[index] ?? ""),
    ...footer,
  ];
}
