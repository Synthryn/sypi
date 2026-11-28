import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Zen mode", label });

export const zenWidth = intSetting({
  id: "zen.width",
  default: 100,
  min: 40,
  max: 300,
  description:
    "Width in columns of the centred conversation and composer in zen mode (never wider than the window).",
  ui: ui("Reading width"),
});
export const zenStatusline = boolSetting({
  id: "zen.statusline",
  default: false,
  description: "Keep the status line in zen mode.",
  ui: ui("Keep the status line"),
});
export const zenTodos = boolSetting({
  id: "zen.todos",
  default: true,
  description: "Keep the todo list and intent line above the composer in zen mode.",
  ui: ui("Keep todos"),
});
export const zenOpenAtStart = boolSetting({
  id: "zen.startOn",
  default: false,
  description: "Start the client in zen mode (read when the client starts).",
  ui: ui("Start in zen mode"),
});

const TEXT = textTable(
  "zen",
  { tab: "Appearance", group: "Zen mode" },
  {
    enterToast: [
      "Zen mode on. Press {key} to leave.",
      "Entered toast",
      "Toast shown on entering zen mode; {key} is the toggle key. Empty shows none.",
    ],
    leaveToast: ["", "Left toast", "Toast shown on leaving zen mode. Empty shows none."],
  },
);

export const ZEN_SETTINGS = [
  zenWidth,
  zenStatusline,
  zenTodos,
  zenOpenAtStart,
  ...Object.values(TEXT),
];

export type ZenConfig = TextValues<typeof TEXT> & {
  readonly width: number;
  readonly statusline: boolean;
  readonly todos: boolean;
  readonly startOn: boolean;
};

export function zenConfig(get: <T>(definition: SettingDefinition<T>) => T): ZenConfig {
  return {
    ...textValues(TEXT, get),
    width: get(zenWidth),
    statusline: get(zenStatusline),
    todos: get(zenTodos),
    startOn: get(zenOpenAtStart),
  };
}
