import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Outline", label });
const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `outline.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group: "Outline", label },
  });

const enabled = boolSetting({
  id: "outline.enabled",
  default: true,
  description: "Offer /outline and the turn-jump keys.",
  ui: ui("Enable outline"),
});
const sidebar = boolSetting({
  id: "outline.sidebar",
  default: false,
  description: "List the turns in the right sidebar (when it is wide enough to show).",
  ui: ui("Outline in the sidebar"),
});
const minTurns = intSetting({
  id: "outline.minTurns",
  default: 2,
  min: 1,
  max: 100,
  description: "Turns the session needs before the sidebar outline appears.",
  ui: ui("Sidebar from turns"),
});
const sidebarMax = intSetting({
  id: "outline.sidebarMax",
  default: 30,
  min: 5,
  max: 200,
  description: "Most recent turns the sidebar lists; earlier ones stay reachable through /outline.",
  ui: ui("Sidebar turns shown"),
});
const previewChars = intSetting({
  id: "outline.previewChars",
  default: 60,
  min: 4,
  max: 400,
  description: "Characters of a user message shown as its outline entry.",
  ui: ui("Preview length"),
});
const title = text("title", "Outline", "Title", "Heading of the outline.");
const placeholder = text(
  "placeholder",
  "Jump to a turn",
  "Placeholder",
  "Hint in the outline picker's search box.",
);
const empty = text("empty", "No turns yet", "Empty", "Shown when the session has no turns.");
const toolsLabel = text("toolsLabel", "{n} tools", "Tool count", "Tool calls of a turn; {n}.");
const earlierLabel = text(
  "earlierLabel",
  "\u2026 {n} earlier",
  "Earlier turns",
  "Line above a sidebar outline that leaves turns out; {n} turns.",
);
const toolLabel = text("toolLabel", "1 tool", "One tool", "A turn with one tool call.");
const untitled = text(
  "untitled",
  "(no text)",
  "Untitled turn",
  "Entry of a user message with no text.",
);

export const OUTLINE_SETTINGS = [
  enabled,
  sidebar,
  minTurns,
  sidebarMax,
  previewChars,
  title,
  placeholder,
  empty,
  toolsLabel,
  toolLabel,
  earlierLabel,
  untitled,
] as const;

export interface OutlineConfig {
  readonly enabled: boolean;
  readonly sidebar: boolean;
  readonly minTurns: number;
  readonly sidebarMax: number;
  readonly previewChars: number;
  readonly title: string;
  readonly placeholder: string;
  readonly empty: string;
  readonly toolsLabel: string;
  readonly toolLabel: string;
  readonly earlierLabel: string;
  readonly untitled: string;
}

export function outlineConfig(get: <T>(definition: SettingDefinition<T>) => T): OutlineConfig {
  return {
    enabled: get(enabled),
    sidebar: get(sidebar),
    minTurns: get(minTurns),
    sidebarMax: get(sidebarMax),
    previewChars: get(previewChars),
    title: get(title),
    placeholder: get(placeholder),
    empty: get(empty),
    toolsLabel: get(toolsLabel),
    toolLabel: get(toolLabel),
    earlierLabel: get(earlierLabel),
    untitled: get(untitled),
  };
}
