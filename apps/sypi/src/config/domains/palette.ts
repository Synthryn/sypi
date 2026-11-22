import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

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

export const paletteProfiles = boolSetting({
  id: "palette.profiles",
  default: true,
  description: "List profiles in the palette; choosing one switches to it.",
  ui: ui("Show profiles"),
});
export const paletteMessages = boolSetting({
  id: "palette.messages",
  default: true,
  description: "Let the palette search the assistant's messages of the open session.",
  ui: ui("Search assistant messages"),
});
export const paletteMessageExcerpt = intSetting({
  id: "palette.messageExcerpt",
  default: 80,
  min: 10,
  max: 400,
  description: "Characters of a matching assistant message the palette shows.",
  ui: ui("Message excerpt length"),
});

const PALETTE_TEXT = textTable(
  "palette",
  { tab: "Interface", group: "Command palette" },
  {
    scopeCommands: ["@commands", "Commands scope", "Typed first, narrows the search to commands."],
    scopeSessions: ["@sessions", "Sessions scope", "Typed first, narrows the search to sessions."],
    scopeSettings: ["@settings", "Settings scope", "Typed first, narrows the search to settings."],
    scopeProfiles: ["@profiles", "Profiles scope", "Typed first, narrows the search to profiles."],
    scopeMessages: [
      "@messages",
      "Messages scope",
      "Typed first, searches the assistant's messages of the open session.",
    ],
    profilesTitle: ["Profiles", "Profiles heading", "Group heading of profiles."],
    messagesTitle: [
      "Assistant messages",
      "Messages heading",
      "Group heading of assistant messages.",
    ],
    emptyLabel: ["No matches", "Empty text", "Shown when the search finds nothing."],
    hints: [
      "Narrow with {scopes}  |  Enter run  |  Esc close",
      "Hints",
      "Line under the results; {scopes} lists the scope words.",
    ],
  },
);

export const PALETTE_SETTINGS = [
  ...Object.values(PALETTE_TEXT),
  paletteProfiles,
  paletteMessages,
  paletteMessageExcerpt,
  paletteTitle,
  palettePlaceholder,
  paletteMaxResults,
  paletteSessions,
  paletteSettings,
  paletteCommandsTitle,
  paletteSessionsTitle,
  paletteSettingsTitle,
] as const;

export type PaletteConfig = TextValues<typeof PALETTE_TEXT> & {
  readonly title: string;
  readonly placeholder: string;
  readonly maxResults: number;
  readonly sessions: boolean;
  readonly settings: boolean;
  readonly commandsTitle: string;
  readonly sessionsTitle: string;
  readonly settingsTitle: string;
  readonly profiles: boolean;
  readonly messages: boolean;
  readonly messageExcerpt: number;
};

export function paletteConfig(get: <T>(definition: SettingDefinition<T>) => T): PaletteConfig {
  return {
    ...textValues(PALETTE_TEXT, get),
    profiles: get(paletteProfiles),
    messages: get(paletteMessages),
    messageExcerpt: get(paletteMessageExcerpt),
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
