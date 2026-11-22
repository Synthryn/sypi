import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Command palette", label });

export const paletteTitle = textSetting({
  id: "palette.title",
  default: "Command palette",
  description: "Heading of the command palette.",
  ui: ui("Title"),
});
export const palettePlaceholder = textSetting({
  id: "palette.placeholder",
  default: "Type a command, session or setting",
  description: "Hint in the palette's search field.",
  ui: ui("Placeholder"),
});
export const paletteMaxResults = intSetting({
  id: "palette.maxResults",
  default: 50,
  min: 1,
  max: 500,
  description: "Most results the palette lists at once.",
  ui: ui("Most results"),
});
export const paletteSessions = boolSetting({
  id: "palette.sessions",
  default: true,
  description: "List open sessions in the palette.",
  ui: ui("Show sessions"),
});
export const paletteSettings = boolSetting({
  id: "palette.settings",
  default: true,
  description: "List settings in the palette; choosing one opens it in Settings.",
  ui: ui("Show settings"),
});
export const paletteCommandsTitle = textSetting({
  id: "palette.commandsTitle",
  default: "Commands",
  description: "Group heading of commands.",
  ui: ui("Commands heading"),
});
export const paletteSessionsTitle = textSetting({
  id: "palette.sessionsTitle",
  default: "Sessions",
  description: "Group heading of sessions.",
  ui: ui("Sessions heading"),
});
export const paletteSettingsTitle = textSetting({
  id: "palette.settingsTitle",
  default: "Settings",
  description: "Group heading of settings.",
  ui: ui("Settings heading"),
});

export const PALETTE_SETTINGS = [
  paletteTitle,
  palettePlaceholder,
  paletteMaxResults,
  paletteSessions,
  paletteSettings,
  paletteCommandsTitle,
  paletteSessionsTitle,
  paletteSettingsTitle,
] as const;

export interface PaletteConfig {
  readonly title: string;
  readonly placeholder: string;
  readonly maxResults: number;
  readonly sessions: boolean;
  readonly settings: boolean;
  readonly commandsTitle: string;
  readonly sessionsTitle: string;
  readonly settingsTitle: string;
}

export function paletteConfig(get: <T>(definition: SettingDefinition<T>) => T): PaletteConfig {
  return {
    title: get(paletteTitle),
    placeholder: get(palettePlaceholder),
    maxResults: get(paletteMaxResults),
    sessions: get(paletteSessions),
    settings: get(paletteSettings),
    commandsTitle: get(paletteCommandsTitle),
    sessionsTitle: get(paletteSessionsTitle),
    settingsTitle: get(paletteSettingsTitle),
  };
}
