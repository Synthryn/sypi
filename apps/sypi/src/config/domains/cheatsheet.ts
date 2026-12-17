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
const twoColumnsFrom = intSetting({
  id: "cheatsheet.twoColumnsFrom",
  default: 90,
  min: 20,
  max: 240,
  description: "Sheet width, in cells, from which the areas sit in two columns; narrower is one.",
  ui: ui("Two columns from"),
});
const stackBelow = intSetting({
  id: "cheatsheet.stackBelow",
  default: 44,
  min: 20,
  max: 240,
  description: "Column width, in cells, below which an entry's keys drop under its name.",
  ui: ui("Stack keys below"),
});

const maxKeys = intSetting({
  id: "cheatsheet.maxKeys",
  default: 2,
  min: 1,
  max: 10,
  description: "Most key chords listed for one action; the rest stay in Settings.",
  ui: ui("Chords per action"),
});

const TEXT = textTable(
  "cheatsheet",
  { group: "Hotkeys" },
  {
    title: ["Hotkeys", "Title", "Heading of the shortcut sheet."],
    placeholder: ["Search keys", "Placeholder", "Hint in the sheet's search field."],
    emptyLabel: ["No matching shortcuts", "Empty text", "Shown when the search finds nothing."],
    rebindLabel: [
      "Rebind keys in Settings",
      "Rebind link",
      "Button that opens Settings on the Keys tab.",
    ],
    unbound: [
      "(unbound)",
      "Unbound label",
      "Shown in Zen's key list for an action that has no key.",
    ],
    closeLabel: ["Close", "Close button", "Label of the close button."],
    global: ["Global", "Global heading", "Heading of the area of app-wide actions."],
    composer: ["Composer", "Composer heading", "Heading of the area of prompt-box actions."],
    transcript: [
      "Transcript",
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
  width,
  twoColumnsFrom,
  stackBelow,
  maxKeys,
] as const;

export type CheatsheetConfig = TextValues<typeof TEXT> & {
  readonly questionMark: boolean;
  readonly width: number;
  readonly twoColumnsFrom: number;
  readonly stackBelow: number;
  readonly maxKeys: number;
};

export function cheatsheetConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): CheatsheetConfig {
  return {
    ...textValues(TEXT, get),
    questionMark: get(questionMark),
    width: get(width),
    twoColumnsFrom: get(twoColumnsFrom),
    stackBelow: get(stackBelow),
    maxKeys: get(maxKeys),
  };
}
