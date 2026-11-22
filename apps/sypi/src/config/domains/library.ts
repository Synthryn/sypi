import { choiceSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Session library" } as const;

export const LIBRARY_ORDERS = ["recent", "title"] as const;
export const LIBRARY_VIEWS = ["active", "archived", "all"] as const;

const LIBRARY_TEXT = textTable("library", UI, {
  title: ["Sessions", "Title", "Heading of the session library."],
  placeholder: ["Search sessions", "Search hint", "Hint in the library's search field."],
  noMatches: ["No session matches", "No matches", "Shown when the search finds nothing."],
  loading: ["Loading sessions", "Loading", "Shown while the runtime lists the sessions."],
  unavailable: [
    "This runtime keeps no session catalogue",
    "Unavailable",
    "Shown when the runtime cannot list sessions.",
  ],
  untitled: ["Untitled session", "Untitled", "Name of a session nobody renamed yet."],
  pinned: ["pinned", "Pinned mark", "Mark beside a pinned session; empty shows none."],
  archived: ["archived", "Archived mark", "Mark beside an archived session; empty shows none."],
  summary: [
    "{shown} of {total}  |  {view}  |  by {order}",
    "Summary",
    "Line under the search; {shown}, {total}, {view} and {order} are filled in.",
  ],
  renaming: ["Rename", "Rename prompt", "Shown before the field while renaming a session."],
  hints: [
    "Enter open  ctrl+t pin  ctrl+d archive  ctrl+r rename  ctrl+s sort  Tab view  Esc close",
    "Hints",
    "Key hints at the bottom of the library.",
  ],
  keyPin: ["ctrl+t", "Pin key", "Pins or unpins the selected session."],
  keyArchive: ["ctrl+d", "Archive key", "Archives or restores the selected session."],
  keyRename: ["ctrl+r", "Rename key", "Starts renaming the selected session."],
  keySort: ["ctrl+s", "Sort key", "Switches between most recent first and by title."],
  recent: ["recent", "Recent order name", "Name of the most-recent-first order."],
  byTitle: ["title", "Title order name", "Name of the by-title order."],
  active: ["active", "Active view name", "Name of the view without archived sessions."],
  archivedView: ["archived", "Archived view name", "Name of the view of archived sessions."],
  all: ["all", "All view name", "Name of the view of every session."],
});

export const libraryOrder = choiceSetting({
  id: "library.order",
  default: "recent",
  options: LIBRARY_ORDERS,
  description: "Order of the library when it opens; pinned sessions always come first.",
  ui: { ...UI, label: "Order" },
});
export const libraryView = choiceSetting({
  id: "library.view",
  default: "active",
  options: LIBRARY_VIEWS,
  description: "Which sessions the library lists when it opens.",
  ui: { ...UI, label: "View" },
});

export const LIBRARY_SETTINGS = [
  ...Object.values(LIBRARY_TEXT),
  libraryOrder,
  libraryView,
] as const;

export type LibraryConfig = TextValues<typeof LIBRARY_TEXT> & {
  readonly order: (typeof LIBRARY_ORDERS)[number];
  readonly view: (typeof LIBRARY_VIEWS)[number];
};

export function libraryConfig(get: <T>(definition: SettingDefinition<T>) => T): LibraryConfig {
  return { ...textValues(LIBRARY_TEXT, get), order: get(libraryOrder), view: get(libraryView) };
}
