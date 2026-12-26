import { boolSetting, intSetting, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Focus mode", label });

const focusWidth = intSetting({
  id: "focus.width",
  default: 100,
  min: 40,
  max: 300,
  description:
    "Width in columns of the centred conversation and composer in focus mode (never wider than the window).",
  ui: ui("Reading width"),
});
const focusStatusline = boolSetting({
  id: "focus.statusline",
  default: false,
  description: "Keep the status line in focus mode.",
  ui: ui("Keep the status line"),
});
const focusTodos = boolSetting({
  id: "focus.todos",
  default: true,
  description: "Keep the todo list and intent line above the composer in focus mode.",
  ui: ui("Keep todos"),
});
const focusOpenAtStart = boolSetting({
  id: "focus.startOn",
  default: false,
  description: "Start the client in focus mode (read when the client starts).",
  ui: ui("Start in focus mode"),
});

const TEXT = textTable(
  "focus",
  { group: "Focus mode" },
  {
    enterToast: [
      "Focus mode on. Press {key} to leave.",
      "Entered toast",
      "Toast shown on entering focus mode; {key} is the toggle key. Empty shows none.",
    ],
    leaveToast: ["", "Left toast", "Toast shown on leaving focus mode. Empty shows none."],
    leaveLabel: ["Leave focus mode", "Leave button", "The button in focus mode that leaves it."],
  },
);

export const FOCUS_SETTINGS = [
  focusWidth,
  focusStatusline,
  focusTodos,
  focusOpenAtStart,
  ...Object.values(TEXT),
];

export type FocusConfig = TextValues<typeof TEXT> & {
  readonly width: number;
  readonly statusline: boolean;
  readonly todos: boolean;
  readonly startOn: boolean;
};

export function focusConfig(get: ReadSetting): FocusConfig {
  return {
    ...textValues(TEXT, get),
    width: get(focusWidth),
    statusline: get(focusStatusline),
    todos: get(focusTodos),
    startOn: get(focusOpenAtStart),
  };
}
