import { boolSetting, type SettingDefinition } from "../registry.ts";
import { RESPONSIVE_SETTINGS } from "./responsive.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Header", label });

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

/** The header's chips, with the small-screen settings the chrome follows. */
export const HEADER_SETTINGS: readonly SettingDefinition[] = [
  headerShowSession,
  headerShowModel,
  ...RESPONSIVE_SETTINGS,
];

export interface HeaderConfig {
  readonly showSession: boolean;
  readonly showModel: boolean;
}

export function headerConfig(get: <T>(definition: SettingDefinition<T>) => T): HeaderConfig {
  return { showSession: get(headerShowSession), showModel: get(headerShowModel) };
}
