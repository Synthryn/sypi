import { boolSetting, choiceSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const BOARD_DENSITIES = ["compact", "comfortable"] as const;

const UI = { tab: "Appearance", group: "Todo board" } as const;

const boardEnabled = boolSetting({
  id: "todoBoard.enabled",
  default: true,
  description: "Offer /board, a kanban view of the agent's todo list.",
  ui: { ...UI, label: "Enable the board" },
});
const boardShowDropped = boolSetting({
  id: "todoBoard.showDropped",
  default: true,
  description: "Give dropped and skipped tasks a column of their own.",
  ui: { ...UI, label: "Skipped column" },
});
const boardCollapseDone = boolSetting({
  id: "todoBoard.collapseDone",
  default: false,
  description: "Start with the done column folded to its heading and count.",
  ui: { ...UI, label: "Collapse done column" },
});
const boardShowElapsed = boolSetting({
  id: "todoBoard.showElapsed",
  default: true,
  description: "Show how long a task has been, or was, in progress on its card.",
  ui: { ...UI, label: "Show elapsed time" },
});
const boardDensity = choiceSetting({
  id: "todoBoard.density",
  default: "comfortable",
  options: BOARD_DENSITIES,
  description: "Compact cards are one line; comfortable cards add the phase and elapsed time.",
  ui: { ...UI, label: "Card density" },
});
const boardMinColumns = intSetting({
  id: "todoBoard.minColumns",
  default: 90,
  min: 20,
  max: 400,
  description: "Below this terminal width the board falls back to one stacked list.",
  ui: { ...UI, label: "Board needs columns" },
});

const boardClearDone = intSetting({
  id: "todoBoard.clearDoneSeconds",
  default: 0,
  min: 0,
  max: 3600,
  description:
    "Seconds a finished task stays in the done column before it leaves the board; 0 keeps it. The agent's own list is untouched.",
  ui: { ...UI, label: "Clear done after (s)" },
});

const BOARD_TEXT = textTable(
  "todoBoard",
  { tab: "Text", group: "Todo board" },
  {
    title: ["Todo board", "Title", "Heading of the board."],
    pending: ["To do", "Pending column", "Heading of the column of waiting tasks."],
    inProgress: ["In progress", "In progress column", "Heading of the column of active tasks."],
    done: ["Done", "Done column", "Heading of the column of finished tasks."],
    dropped: ["Skipped", "Skipped column", "Heading of the column of dropped tasks."],
    steps: [
      "{done}/{total} in {phase}",
      "Phase line",
      "Phase progress on a card; {done}, {total}, {phase}.",
    ],
    empty: ["Nothing here", "Empty column", "Shown in a column without tasks."],
    noPlan: ["The agent has no todo list yet.", "No plan", "Shown while the agent keeps no plan."],
    notePrompt: ["Note", "Note prompt", "Label before the note being typed."],
    sentNote: ["Queued your note for the agent.", "Note sent", "Shown after a note was queued."],
    sentSkip: ["Asked the agent to skip it.", "Skip sent", "Shown after a skip was queued."],
    openLabel: ["Board", "Open button", "Label of the todo panel's button that opens the board."],
    close: ["Close", "Close button", "Label of the button that closes the board."],
    hints: [
      "←→↑↓ move · n note · s skip · c fold done · Esc close",
      "Hints",
      "Key hints at the bottom of the board.",
    ],
    noteHints: ["Enter send · Esc cancel", "Note hints", "Key hints while a note is typed."],
  },
);

export const TODO_BOARD_SETTINGS = [
  boardEnabled,
  boardShowDropped,
  boardCollapseDone,
  boardShowElapsed,
  boardDensity,
  boardMinColumns,
  boardClearDone,
  ...Object.values(BOARD_TEXT),
] as const;

export type TodoBoardText = TextValues<typeof BOARD_TEXT>;

export type TodoBoardConfig = TodoBoardText & {
  readonly enabled: boolean;
  readonly showDropped: boolean;
  readonly collapseDone: boolean;
  readonly showElapsed: boolean;
  readonly density: (typeof BOARD_DENSITIES)[number];
  readonly minColumns: number;
  readonly clearDoneSeconds: number;
};

export function todoBoardConfig(get: <T>(definition: SettingDefinition<T>) => T): TodoBoardConfig {
  return {
    ...textValues(BOARD_TEXT, get),
    enabled: get(boardEnabled),
    showDropped: get(boardShowDropped),
    collapseDone: get(boardCollapseDone),
    showElapsed: get(boardShowElapsed),
    density: get(boardDensity),
    minColumns: get(boardMinColumns),
    clearDoneSeconds: get(boardClearDone),
  };
}
