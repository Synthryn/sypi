import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Projects" } as const;
const ui = (label: string) => ({ ...UI, label });

const listSize = intSetting({
  id: "projects.listSize",
  default: 12,
  min: 1,
  max: 100,
  description: "How many projects the switcher lists and remembers; pinned ones always stay.",
  ui: ui("Projects listed"),
});
const card = boolSetting({
  id: "projects.card",
  default: true,
  description: "Show the projects card on the home dashboard.",
  ui: ui("Home card"),
});
const cardSize = intSetting({
  id: "projects.cardSize",
  default: 3,
  min: 1,
  max: 8,
  description: "How many projects the home card lists.",
  ui: ui("Home card projects"),
});
const width = intSetting({
  id: "projects.width",
  default: 90,
  min: 40,
  max: 240,
  description: "Width of the switcher, in cells; it never exceeds the window.",
  ui: ui("Switcher width"),
});

const PROJECTS_TEXT = textTable("projects", UI, {
  title: ["Projects", "Title", "Heading of the switcher and of the home card."],
  placeholder: ["Search projects", "Search hint", "Hint in the switcher's search field."],
  empty: [
    "No projects yet. Folders you work in show up here.",
    "Empty text",
    "Shown when no project is remembered.",
  ],
  noMatch: ["No project matches", "No match text", "Shown when the search finds nothing."],
  current: ["here", "Current badge", "Badge on the project the session is in."],
  sessions: ["{count} sessions", "Session count", "How a project's session count reads; {count}."],
  session: ["1 session", "One session", "How a project with one session reads."],
  noRepo: ["no git", "No repository", "Shown under a project that is not a git repository."],
  missing: ["missing", "Missing folder", "Shown under a project whose folder is gone."],
  pin: ["Pin", "Pin label", "Name of the pin button."],
  unpin: ["Unpin", "Unpin label", "Name of the unpin button."],
  newTab: [
    "Open in a new tab",
    "New tab label",
    "Name of the button that opens a project in a new tab.",
  ],
  remove: ["Remove from list", "Remove label", "Name of the button that forgets a project."],
  actions: [
    "Actions for",
    "Actions label",
    "Name of the narrow-window button that shows a project's buttons; the project name follows.",
  ],
  all: ["All projects", "All button", "Name of the home card button that opens the switcher."],
  hints: [
    "↵ open · alt+t new tab · alt+p pin · alt+x remove",
    "Hint line",
    "Key hints under the switcher's list; empty hides them.",
  ],
});

export const PROJECTS_SETTINGS: readonly SettingDefinition[] = [
  listSize,
  card,
  cardSize,
  width,
  ...Object.values(PROJECTS_TEXT),
] as SettingDefinition[];

export interface ProjectsConfig {
  readonly listSize: number;
  readonly card: boolean;
  readonly cardSize: number;
  readonly width: number;
  readonly text: TextValues<typeof PROJECTS_TEXT>;
}

export function projectsConfig(get: <T>(definition: SettingDefinition<T>) => T): ProjectsConfig {
  return {
    listSize: get(listSize),
    card: get(card),
    cardSize: get(cardSize),
    width: get(width),
    text: textValues(PROJECTS_TEXT, get),
  };
}
