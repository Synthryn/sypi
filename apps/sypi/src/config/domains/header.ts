import { boolSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { RESPONSIVE_SETTINGS } from "./responsive.ts";

const ui = (label: string) => ({ tab: "Header", group: "Header", label });

export const headerShowSession = boolSetting({
  id: "header.showSession",
  default: true,
  description: "Show the session name as a chip at the right of the header.",
  ui: ui("Show session name"),
});
export const headerShowModel = boolSetting({
  id: "header.showModel",
  default: true,
  description: "Show the model in use as a chip at the right of the header.",
  ui: ui("Show model"),
});
export const headerShowTitle = boolSetting({
  id: "header.showTitle",
  default: true,
  description: "Show the app title beside the mark.",
  ui: ui("Show title"),
});
export const headerShowMark = boolSetting({
  id: "header.showMark",
  default: true,
  description: "Show the mark at the left of the header.",
  ui: ui("Show mark"),
});

export const headerShowSettings = boolSetting({
  id: "header.showSettings",
  default: true,
  description: "Show the settings icon button at the right of the header.",
  ui: ui("Show settings button"),
});
export const headerSettingsLabel = textSetting({
  id: "header.settingsLabel",
  default: "Settings",
  description: "The settings icon button's accessible name and tooltip.",
  ui: ui("Settings button label"),
});

/** The header's chips, with the small-screen settings the chrome follows. */
export const HEADER_SETTINGS: readonly SettingDefinition[] = [
  headerShowSession,
  headerShowModel,
  headerShowTitle,
  headerShowMark,
  headerShowSettings,
  headerSettingsLabel,
  ...RESPONSIVE_SETTINGS,
];

export interface HeaderConfig {
  readonly showSession: boolean;
  readonly showModel: boolean;
  readonly showTitle: boolean;
  readonly showMark: boolean;
  readonly showSettings: boolean;
  readonly settingsLabel: string;
}

export function headerConfig(get: <T>(definition: SettingDefinition<T>) => T): HeaderConfig {
  return {
    showSession: get(headerShowSession),
    showModel: get(headerShowModel),
    showTitle: get(headerShowTitle),
    showMark: get(headerShowMark),
    showSettings: get(headerShowSettings),
    settingsLabel: get(headerSettingsLabel),
  };
}
