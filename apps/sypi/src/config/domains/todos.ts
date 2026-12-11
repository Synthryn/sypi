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

const todosEnabled = boolSetting({
  id: "todos.enabled",
  default: true,
  description: "Show the plan the agent keeps while it works.",
  ui: { tab: "Appearance", group: "Todos", label: "Show todos" },
});
const todosTitle = textSetting({
  id: "todos.title",
  default: "Todos",
  empty: true,
  description: "Heading of the todo list.",
  ui: { tab: "Labels", group: "Todos", label: "Title" },
});
const todosGlyphOpen = glyph("glyphOpen", "\u25be", "Expanded heading");
const todosGlyphClosed = glyph("glyphClosed", "\u25b8", "Collapsed heading");
const todosGlyphPending = glyph("glyphPending", "\u25cb", "Pending");
const todosGlyphProgress = glyph("glyphInProgress", "\u25ba", "In progress");
const todosGlyphDone = glyph("glyphDone", "\u25cf", "Done");
const todosGlyphDropped = glyph("glyphDropped", "\u00d7", "Dropped");
const todosColorPending = color("colorPending", "subtle", "Pending");
const todosColorProgress = color("colorInProgress", "accent", "In progress");
const todosColorDone = color("colorDone", "success", "Done");
const todosColorDropped = color("colorDropped", "subtle", "Dropped");

const label = (key: string, value: string, name: string) =>
  textSetting({
    id: `todos.${key}`,
    default: value,
    empty: true,
    description: `Word the transcript card uses for the "${name.toLowerCase()}" operation.`,
    ui: { tab: "Labels", group: "Todo card", label: name },
  });
const todosPhaseCount = textSetting({
  id: "todos.phaseCount",
  default: "{done}/{total}",
  empty: true,
  description: "Progress after each phase name; {done} and {total} are replaced. Empty hides it.",
  ui: { tab: "Labels", group: "Todos", label: "Phase progress" },
});
const todosCollapseOthers = boolSetting({
  id: "todos.collapseOtherPhases",
  default: true,
  description:
    "Draw every phase except the current one as its heading with progress; the current phase stays open.",
  ui: { tab: "Appearance", group: "Todos", label: "Collapse other phases" },
});
const todosClearAfter = intSetting({
  id: "todos.clearAfterSeconds",
  default: 0,
  min: 0,
  max: 86_400,
  description:
    "Seconds a finished task stays in the todo list before it is cleared from view; 0 never clears it. The agent's own list is untouched.",
  ui: { tab: "Appearance", group: "Todos", label: "Clear finished after (s)" },
});
const todosCardEnabled = boolSetting({
  id: "todos.cardEnabled",
  default: true,
  description: "Show a compact card in the transcript for each todo update.",
  ui: { tab: "Appearance", group: "Todo card", label: "Show update cards" },
});
const todosCardMaxTasks = intSetting({
  id: "todos.cardMaxTasks",
  default: 6,
  min: 1,
  max: 50,
  description: "Tasks a todo update card lists before it says how many more there are.",
  ui: { tab: "Appearance", group: "Todo card", label: "Tasks listed" },
});
const todosCardMore = textSetting({
  id: "todos.cardMore",
  default: "+{count} more",
  empty: true,
  description: "Line that closes a card with more tasks than it lists; {count} is replaced.",
  ui: { tab: "Labels", group: "Todo card", label: "More tasks" },
});
const todosCardInit = label("cardInit", "Planned", "Plan");
const todosCardStart = label("cardStart", "Started", "Start");
const todosCardDone = label("cardDone", "Completed", "Done");
const todosCardDrop = label("cardDrop", "Dropped", "Drop");
const todosCardRemove = label("cardRemove", "Removed", "Remove");
const todosCardAppend = label("cardAppend", "Added", "Add");
const todosCardView = label("cardView", "Reviewed", "View");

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
  todosCollapseOthers,
  todosClearAfter,
  todosCardEnabled,
  todosCardMaxTasks,
  todosCardMore,
  todosCardInit,
  todosCardStart,
  todosCardDone,
  todosCardDrop,
  todosCardRemove,
  todosCardAppend,
  todosCardView,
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
  readonly phase: { readonly count: string; readonly collapseOthers: boolean };
  readonly clearAfterSeconds: number;
  readonly card: {
    readonly enabled: boolean;
    readonly maxTasks: number;
    readonly more: string;
    readonly labels: {
      readonly init: string;
      readonly start: string;
      readonly done: string;
      readonly drop: string;
      readonly rm: string;
      readonly append: string;
      readonly view: string;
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
    phase: { count: get(todosPhaseCount), collapseOthers: get(todosCollapseOthers) },
    clearAfterSeconds: get(todosClearAfter),
    card: {
      enabled: get(todosCardEnabled),
      maxTasks: get(todosCardMaxTasks),
      more: get(todosCardMore),
      labels: {
        init: get(todosCardInit),
        start: get(todosCardStart),
        done: get(todosCardDone),
        drop: get(todosCardDrop),
        rm: get(todosCardRemove),
        append: get(todosCardAppend),
        view: get(todosCardView),
      },
    },
  };
}
