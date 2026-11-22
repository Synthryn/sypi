import { boolSetting, choiceSetting, textSetting, type SettingDefinition } from "../registry.ts";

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
export const todosGlyphProgress = glyph("glyphInProgress", "\u25d0", "In progress");
export const todosGlyphDone = glyph("glyphDone", "\u25cf", "Done");
export const todosGlyphDropped = glyph("glyphDropped", "\u2715", "Dropped");
export const todosColorPending = color("colorPending", "subtle", "Pending");
export const todosColorProgress = color("colorInProgress", "accent", "In progress");
export const todosColorDone = color("colorDone", "success", "Done");
export const todosColorDropped = color("colorDropped", "subtle", "Dropped");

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
  };
}
