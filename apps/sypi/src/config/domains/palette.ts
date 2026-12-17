import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Command palette", label });

export const paletteTitle = textSetting({
  id: "palette.title",
  default: "Command palette",
  description: "Heading of the command palette.",
  ui: ui("Title"),
});
const palettePlaceholder = textSetting({
  id: "palette.placeholder",
  default: "Type a command, session or setting",
  description: "Hint in the palette's search field.",
  ui: ui("Placeholder"),
});
const paletteMaxResults = intSetting({
  id: "palette.maxResults",
  default: 15,
  min: 1,
  max: 500,
  description: "Results the palette lists before a Load more row; each press adds as many.",
  ui: ui("Most results"),
});
const paletteTotalLimit = intSetting({
  id: "palette.totalLimit",
  default: 50,
  min: 1,
  max: 5000,
  description: "Results the palette lists in all, over every Load more press.",
  ui: ui("Most results in all"),
});
const paletteSessions = boolSetting({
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
const paletteCommandsTitle = textSetting({
  id: "palette.commandsTitle",
  default: "Commands",
  description: "Group heading of commands.",
  ui: ui("Commands heading"),
});
const paletteSessionsTitle = textSetting({
  id: "palette.sessionsTitle",
  default: "Sessions",
  description: "Group heading of sessions.",
  ui: ui("Sessions heading"),
});
const paletteSettingsTitle = textSetting({
  id: "palette.settingsTitle",
  default: "Settings",
  description: "Group heading of settings.",
  ui: ui("Settings heading"),
});

const paletteWidth = intSetting({
  id: "palette.width",
  default: 70,
  min: 30,
  max: 200,
  description: "Columns wide the command palette is, as far as the window allows.",
  ui: ui("Width"),
});
const paletteTop = intSetting({
  id: "palette.top",
  default: 25,
  min: 0,
  max: 60,
  description: "Percent of the window's height between its top edge and the command palette.",
  ui: ui("Distance from the top (%)"),
});
const paletteRows = intSetting({
  id: "palette.rows",
  default: 24,
  min: 10,
  max: 60,
  description:
    "Rows the command palette is tall on a window with room, as far as the window allows.",
  ui: ui("Height"),
});
const paletteRowsNarrow = intSetting({
  id: "palette.rowsNarrow",
  default: 18,
  min: 10,
  max: 60,
  description:
    "Rows the command palette is tall on a phone or narrow window, as far as the window allows.",
  ui: ui("Height on a narrow window"),
});
const paletteProfiles = boolSetting({
  id: "palette.profiles",
  default: true,
  description: "List profiles in the palette; choosing one switches to it.",
  ui: ui("Show profiles"),
});
const paletteMessages = boolSetting({
  id: "palette.messages",
  default: true,
  description: "Let the palette search the assistant's messages of the open session.",
  ui: ui("Search assistant messages"),
});
const paletteMessageExcerpt = intSetting({
  id: "palette.messageExcerpt",
  default: 80,
  min: 10,
  max: 400,
  description: "Characters of a matching assistant message the palette shows.",
  ui: ui("Message excerpt length"),
});

const paletteLabelLength = intSetting({
  id: "palette.labelLength",
  default: 120,
  min: 20,
  max: 240,
  description: "Longest entry name the palette lists; a longer one is cut with an ellipsis.",
  ui: ui("Entry name length"),
});

const paletteRecents = boolSetting({
  id: "palette.recents",
  default: true,
  description:
    "Remember what you choose in the palette and list the recent and frequent entries first (kept per profile).",
  ui: ui("Recent entries"),
});
const paletteRecentsShown = intSetting({
  id: "palette.recentsShown",
  default: 5,
  min: 1,
  max: 30,
  description: "Most recent or frequent entries listed ahead of the rest.",
  ui: ui("Recent entries shown"),
});
const paletteRecentsKept = intSetting({
  id: "palette.recentsKept",
  default: 50,
  min: 1,
  max: 500,
  description: "Entries remembered per profile; the least used and oldest are forgotten first.",
  ui: ui("Recent entries kept"),
});
const paletteRecentsHalfLife = intSetting({
  id: "palette.recentsHalfLife",
  default: 14,
  min: 1,
  max: 365,
  description: "Days after which a past use counts half as much as a use today.",
  ui: ui("Recent entries half-life (days)"),
});

const paletteFeatured = textSetting({
  id: "palette.featured",
  default:
    "help.open cheatsheet.open model.pick model.effort model.fast session.new session.switch session.tree",
  empty: true,
  description:
    "Action ids, space separated, that lead the commands while nothing is typed; the rest follow.",
  ui: ui("Commands listed first"),
});

const paletteChordFirst = textSetting({
  id: "palette.chordFirst",
  default: "session.new cheatsheet.open settings.open",
  empty: true,
  description:
    "Action ids, space separated, whose key chord is shown beside them in the palette; every other action shows its slash command first.",
  ui: ui("Commands shown by their key"),
});

const PALETTE_TEXT = textTable(
  "palette",
  { group: "Command palette" },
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
    recentsTitle: ["Recent", "Recent heading", "Group heading of the recent and frequent entries."],
    profilesTitle: ["Profiles", "Profiles heading", "Group heading of profiles."],
    messagesTitle: [
      "Assistant messages",
      "Messages heading",
      "Group heading of assistant messages.",
    ],
    emptyLabel: ["No matches", "Empty text", "Shown when the search finds nothing."],
    sheetHint: [
      "type to filter · ↑↓ select · ⏎ run · esc close",
      "Zen key hints",
      "Key hints under the palette in zen mode.",
    ],
    hints: [
      "Narrow with {scopes}",
      "Hints",
      "Line under the results; {scopes} lists the scope words.",
    ],
    loadMore: [
      "Load more",
      "Load more row",
      "Zen's row at the end of a long list that shows the next page.",
    ],
    loadMoreCount: [
      "{count} more",
      "Load more count",
      "Beside Zen's Load more row; {count} is how many are left.",
    ],
  },
);

export const PALETTE_SETTINGS = [
  ...Object.values(PALETTE_TEXT),
  paletteRecents,
  paletteRecentsShown,
  paletteRecentsKept,
  paletteRecentsHalfLife,
  paletteFeatured,
  paletteChordFirst,
  paletteProfiles,
  paletteMessages,
  paletteMessageExcerpt,
  paletteLabelLength,
  paletteTitle,
  palettePlaceholder,
  paletteMaxResults,
  paletteTotalLimit,
  paletteSessions,
  paletteSettings,
  paletteCommandsTitle,
  paletteSessionsTitle,
  paletteSettingsTitle,
  paletteWidth,
  paletteTop,
  paletteRows,
  paletteRowsNarrow,
] as const;

export type PaletteConfig = TextValues<typeof PALETTE_TEXT> & {
  readonly title: string;
  readonly placeholder: string;
  readonly maxResults: number;
  readonly totalLimit: number;
  readonly width: number;
  readonly top: number;
  readonly rows: number;
  readonly rowsNarrow: number;
  readonly sessions: boolean;
  readonly settings: boolean;
  readonly commandsTitle: string;
  readonly sessionsTitle: string;
  readonly settingsTitle: string;
  readonly recents: boolean;
  readonly recentsShown: number;
  readonly recentsKept: number;
  readonly recentsHalfLife: number;
  readonly featured: string;
  readonly chordFirst: string;
  readonly profiles: boolean;
  readonly messages: boolean;
  readonly messageExcerpt: number;
  readonly labelLength: number;
};

export function paletteConfig(get: <T>(definition: SettingDefinition<T>) => T): PaletteConfig {
  return {
    ...textValues(PALETTE_TEXT, get),
    recents: get(paletteRecents),
    recentsShown: get(paletteRecentsShown),
    recentsKept: get(paletteRecentsKept),
    recentsHalfLife: get(paletteRecentsHalfLife),
    featured: get(paletteFeatured),
    chordFirst: get(paletteChordFirst),
    profiles: get(paletteProfiles),
    messages: get(paletteMessages),
    messageExcerpt: get(paletteMessageExcerpt),
    labelLength: get(paletteLabelLength),
    title: get(paletteTitle),
    placeholder: get(palettePlaceholder),
    maxResults: get(paletteMaxResults),
    totalLimit: get(paletteTotalLimit),
    width: get(paletteWidth),
    top: get(paletteTop),
    rows: get(paletteRows),
    rowsNarrow: get(paletteRowsNarrow),
    sessions: get(paletteSessions),
    settings: get(paletteSettings),
    commandsTitle: get(paletteCommandsTitle),
    sessionsTitle: get(paletteSessionsTitle),
    settingsTitle: get(paletteSettingsTitle),
  };
}
