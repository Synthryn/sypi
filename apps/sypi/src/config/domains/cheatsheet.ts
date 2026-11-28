import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Keyboard shortcuts", label });

const questionMark = boolSetting({
  id: "cheatsheet.questionMark",
  default: true,
  description: "Open the shortcut sheet when ? is typed into an empty composer.",
  ui: ui("Open on ?"),
});
const width = intSetting({
  id: "cheatsheet.width",
  default: 120,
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
  { tab: "Interface", group: "Keyboard shortcuts" },
  {
    title: ["Keyboard shortcuts", "Title", "Heading of the shortcut sheet."],
    placeholder: [
      "Search shortcuts and commands",
      "Placeholder",
      "Hint in the sheet's search field.",
    ],
    emptyLabel: ["No matching shortcuts", "Empty text", "Shown when the search finds nothing."],
    rebindLabel: [
      "Rebind keys in Settings",
      "Rebind link",
      "Button that opens Settings on the Keys tab.",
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
