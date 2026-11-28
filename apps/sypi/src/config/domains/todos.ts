import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { TODO_BOARD_SETTINGS } from "./todo-board.ts";

export const TODO_COLORS = [
  "ink",
  "subtle",
  "accent",
  "success",
  "warning",
  "danger",
  "info",
] as const;

const glyph = (key: string, value: string, label: string) =>
  textSetting({
    id: `todos.${key}`,
    default: value,
    empty: true,
    description: `Marker in front of ${label.toLowerCase()} items.`,
    ui: { tab: "Appearance", group: "Todos", label },
  });
const color = (key: string, value: (typeof TODO_COLORS)[number], label: string) =>
  choiceSetting({
    id: `todos.${key}`,
    default: value,
    options: TODO_COLORS,
    description: `Theme colour of ${label.toLowerCase()} items.`,
    ui: { tab: "Appearance", group: "Todos", label },
  });

export const todosEnabled = boolSetting({
  id: "todos.enabled",
  default: true,
  description: "Show the plan the agent keeps while it works.",
  ui: { tab: "Appearance", group: "Todos", label: "Show todos" },
});
export const todosTitle = textSetting({
  id: "todos.title",
  default: "Todos",
  empty: true,
  description: "Heading of the todo list.",
  ui: { tab: "Text", group: "Todos", label: "Title" },
});
export const todosGlyphOpen = glyph("glyphOpen", "\u25be", "Expanded heading");
export const todosGlyphClosed = glyph("glyphClosed", "\u25b8", "Collapsed heading");
export const todosGlyphPending = glyph("glyphPending", "\u25cb", "Pending");
export const todosGlyphProgress = glyph("glyphInProgress", "\u25ba", "In progress");
export const todosGlyphDone = glyph("glyphDone", "\u25cf", "Done");
export const todosGlyphDropped = glyph("glyphDropped", "\u00d7", "Dropped");
export const todosColorPending = color("colorPending", "subtle", "Pending");
export const todosColorProgress = color("colorInProgress", "accent", "In progress");
export const todosColorDone = color("colorDone", "success", "Done");
export const todosColorDropped = color("colorDropped", "subtle", "Dropped");

const label = (key: string, value: string, name: string) =>
  textSetting({
    id: `todos.${key}`,
    default: value,
    empty: true,
    description: `Word the transcript card uses for the "${name.toLowerCase()}" operation.`,
    ui: { tab: "Text", group: "Todo card", label: name },
  });
export const todosPhaseCount = textSetting({
  id: "todos.phaseCount",
  default: "{done}/{total}",
  empty: true,
  description: "Progress after each phase name; {done} and {total} are replaced. Empty hides it.",
  ui: { tab: "Text", group: "Todos", label: "Phase progress" },
});
export const todosCollapseDone = boolSetting({
  id: "todos.collapseDonePhases",
  default: false,
  description: "Draw a phase with every task done or dropped as its heading only.",
  ui: { tab: "Appearance", group: "Todos", label: "Collapse finished phases" },
});
export const todosCardEnabled = boolSetting({
  id: "todos.cardEnabled",
  default: true,
  description: "Show a compact card in the transcript for each todo update.",
  ui: { tab: "Appearance", group: "Todo card", label: "Show update cards" },
});
export const todosCardMaxTasks = intSetting({
  id: "todos.cardMaxTasks",
  default: 6,
  min: 1,
  max: 50,
  description: "Tasks a todo update card lists before it says how many more there are.",
  ui: { tab: "Appearance", group: "Todo card", label: "Tasks listed" },
});
export const todosCardMore = textSetting({
  id: "todos.cardMore",
  default: "+{count} more",
  empty: true,
  description: "Line that closes a card with more tasks than it lists; {count} is replaced.",
  ui: { tab: "Text", group: "Todo card", label: "More tasks" },
});
export const todosCardInit = label("cardInit", "Planned", "Plan");
export const todosCardStart = label("cardStart", "Started", "Start");
export const todosCardDone = label("cardDone", "Completed", "Done");
export const todosCardDrop = label("cardDrop", "Dropped", "Drop");
export const todosCardAppend = label("cardAppend", "Added", "Add");

export const TODOS_SETTINGS = [
  todosEnabled,
  todosTitle,
  todosGlyphOpen,
  todosGlyphClosed,
  todosGlyphPending,
  todosGlyphProgress,
  todosGlyphDone,
  todosGlyphDropped,
  todosColorPending,
  todosColorProgress,
  todosColorDone,
  todosColorDropped,
  todosPhaseCount,
  todosCollapseDone,
  todosCardEnabled,
  todosCardMaxTasks,
  todosCardMore,
  todosCardInit,
  todosCardStart,
  todosCardDone,
  todosCardDrop,
  todosCardAppend,
  ...TODO_BOARD_SETTINGS,
] as const;

export type TodoColor = (typeof TODO_COLORS)[number];

export interface TodosConfig {
  readonly enabled: boolean;
  readonly title: string;
  readonly glyphs: {
    readonly open: string;
    readonly closed: string;
    readonly pending: string;
    readonly inProgress: string;
    readonly done: string;
    readonly dropped: string;
  };
  readonly colors: {
    readonly pending: TodoColor;
    readonly inProgress: TodoColor;
    readonly done: TodoColor;
    readonly dropped: TodoColor;
  };
  readonly phase: { readonly count: string; readonly collapseDone: boolean };
  readonly card: {
    readonly enabled: boolean;
    readonly maxTasks: number;
    readonly more: string;
    readonly labels: {
      readonly init: string;
      readonly start: string;
      readonly done: string;
      readonly drop: string;
      readonly append: string;
    };
  };
}

export function todosConfig(get: <T>(definition: SettingDefinition<T>) => T): TodosConfig {
  return {
    enabled: get(todosEnabled),
    title: get(todosTitle),
    glyphs: {
      open: get(todosGlyphOpen),
      closed: get(todosGlyphClosed),
      pending: get(todosGlyphPending),
      inProgress: get(todosGlyphProgress),
      done: get(todosGlyphDone),
      dropped: get(todosGlyphDropped),
    },
    colors: {
      pending: get(todosColorPending),
      inProgress: get(todosColorProgress),
      done: get(todosColorDone),
      dropped: get(todosColorDropped),
    },
    phase: { count: get(todosPhaseCount), collapseDone: get(todosCollapseDone) },
    card: {
      enabled: get(todosCardEnabled),
      maxTasks: get(todosCardMaxTasks),
      more: get(todosCardMore),
      labels: {
        init: get(todosCardInit),
        start: get(todosCardStart),
        done: get(todosCardDone),
        drop: get(todosCardDrop),
        append: get(todosCardAppend),
      },
    },
  };
}
