import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Hotkey sheet", label });

const questionMark = boolSetting({
  id: "cheatsheet.questionMark",
  default: true,
  description: "Open the shortcut sheet when ? is typed into an empty composer.",
  ui: ui("Open on ?"),
});
const width = intSetting({
  id: "cheatsheet.width",
  default: 80,
  min: 40,
  max: 240,
  description: "Width of the shortcut sheet, in cells; it never exceeds the window.",
  ui: ui("Width"),
});

const maxKeys = intSetting({
  id: "cheatsheet.maxKeys",
  default: 2,
  min: 1,
  max: 10,
  description: "Most key chords listed for one action; the rest stay in Settings.",
  ui: ui("Chords per action"),
});

const listUnbound = boolSetting({
  id: "cheatsheet.listUnbound",
  default: false,
  description:
    "List every command without a key in the shortcut sheet, not only those its table names.",
  ui: ui("List unbound commands"),
});
const listQuestionMark = boolSetting({
  id: "cheatsheet.listQuestionMark",
  default: false,
  description: "Name ? beside F1 in the sheet when ? opens it.",
  ui: ui("Show ? beside F1"),
});

const TEXT = textTable(
  "cheatsheet",
  { group: "Hotkeys" },
  {
    title: ["Hotkeys", "Title", "Heading of the shortcut sheet."],
    placeholder: ["Search keys", "Placeholder", "Hint in the sheet's search field."],
    emptyLabel: ["No matching shortcuts", "Empty text", "Shown when the search finds nothing."],
    unbound: [
      "(unbound)",
      "Unbound label",
      "Shown in Zen's key list for an action that has no key.",
    ],
    closeLabel: ["Close", "Close button", "Label of the close button."],
    global: ["Global", "Global heading", "Heading of the area of app-wide actions."],
    composer: ["Composer", "Composer heading", "Heading of the area of prompt-box actions."],
    transcript: [
      "Conversation",
      "Transcript heading",
      "Heading of the area of conversation actions.",
    ],
    approvals: ["Approvals", "Approvals heading", "Heading of the area of approval actions."],
    panes: ["Panes and views", "Panes heading", "Heading of the area of pane and view actions."],
    helpTitle: ["Help", "Help title", "Heading of the help dialog."],
    helpPlaceholder: ["Search help", "Help placeholder", "Hint in the help dialog's search field."],
    helpStart: ["Start", "Help start heading", "Heading of the help dialog's first steps."],
    helpLearn: ["Learn", "Help learn heading", "Heading of the help dialog's topics."],
    helpAliases: [
      "Other names for a command",
      "Help names heading",
      "Heading of the help dialog's list of alternative slash names.",
    ],
    helpMessage: ["Type a message", "Help message row", "Help row for sending a message."],
    helpCommands: ["Commands", "Help commands row", "Help row for the slash command menu."],
    helpAttach: ["Attach a file", "Help attach row", "Help row for attaching files with @."],
    helpPalette: ["Command palette", "Help palette row", "Help row for the command palette."],
    helpKeys: ["Every key", "Help keys row", "Help row for the shortcut sheet."],
    plugins: ["Plugins", "Plugins heading", "Heading of the area of plugin actions."],
  },
);

export const CHEATSHEET_SETTINGS = [
  ...Object.values(TEXT),
  questionMark,
  listQuestionMark,
  listUnbound,
  width,
  maxKeys,
] as const;

export type CheatsheetConfig = TextValues<typeof TEXT> & {
  readonly questionMark: boolean;
  readonly listQuestionMark: boolean;
  readonly listUnbound: boolean;
  readonly width: number;
  readonly maxKeys: number;
};

export function cheatsheetConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): CheatsheetConfig {
  return {
    ...textValues(TEXT, get),
    questionMark: get(questionMark),
    listQuestionMark: get(listQuestionMark),
    listUnbound: get(listUnbound),
    width: get(width),
    maxKeys: get(maxKeys),
  };
}
