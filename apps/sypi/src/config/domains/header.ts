import { boolSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { RESPONSIVE_SETTINGS } from "./responsive.ts";

const ui = (label: string) => ({ tab: "Header", group: "Header", label });

const headerShowSession = boolSetting({
  id: "header.showSession",
  default: true,
  description: "Show the session name as a chip at the right of the header.",
  ui: ui("Show session name"),
});
const headerShowModel = boolSetting({
  id: "header.showModel",
  default: true,
  description: "Show the model in use as a chip at the right of the header.",
  ui: ui("Show model"),
});
const headerShowTitle = boolSetting({
  id: "header.showTitle",
  default: false,
  description: "Show the app title beside the mark.",
  ui: ui("Show title"),
});
const headerShowMark = boolSetting({
  id: "header.showMark",
  default: true,
  description: "Show the mark at the left of the header.",
  ui: ui("Show mark"),
});

const headerShowSettings = boolSetting({
  id: "header.showSettings",
  default: true,
  description: "Show the settings icon button at the right of the header.",
  ui: ui("Show settings button"),
});
const headerShowGear = boolSetting({
  id: "header.showGear",
  default: true,
  description: "Show a gear icon button at the far right edge of the header, after Commands.",
  ui: ui("Show gear button"),
});
const headerSettingsLabel = textSetting({
  id: "header.settingsLabel",
  default: "Settings",
  description: "The settings button label.",
  ui: ui("Settings button label"),
});

const headerSidebarSettingsLabel = textSetting({
  id: "header.sidebarSettingsLabel",
  default: "Workspace settings",
  description: "The name of the sidebar footer's settings button.",
  ui: ui("Sidebar settings button label"),
});

/** The header's chips, with the small-screen settings the chrome follows. */
export const HEADER_SETTINGS: readonly SettingDefinition[] = [
  headerShowSession,
  headerShowModel,
  headerShowTitle,
  headerShowMark,
  headerShowSettings,
  headerShowGear,
  headerSettingsLabel,
  headerSidebarSettingsLabel,
  ...RESPONSIVE_SETTINGS,
];

export interface HeaderConfig {
  readonly showSession: boolean;
  readonly showModel: boolean;
  readonly showTitle: boolean;
  readonly showMark: boolean;
  readonly showSettings: boolean;
  readonly showGear: boolean;
  readonly settingsLabel: string;
  readonly sidebarSettingsLabel: string;
}

export function headerConfig(get: <T>(definition: SettingDefinition<T>) => T): HeaderConfig {
  return {
    showSession: get(headerShowSession),
    showModel: get(headerShowModel),
    showTitle: get(headerShowTitle),
    showMark: get(headerShowMark),
    showSettings: get(headerShowSettings),
    showGear: get(headerShowGear),
    settingsLabel: get(headerSettingsLabel),
    sidebarSettingsLabel: get(headerSidebarSettingsLabel),
  };
}
