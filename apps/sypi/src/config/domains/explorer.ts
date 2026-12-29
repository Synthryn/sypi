import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type ReadSetting,
  commaList,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({
  tab: "Interface",
  group: "File explorer",
  label,
});

const EXPLORER_SORTS = ["name", "modified", "size"] as const;
const EXPLORER_MARKER_STYLES = ["letters", "symbols"] as const;

const TEXT = textTable(
  "explorer",
  { group: "File explorer" },
  {
    title: ["Files", "Title", "Heading of the file tree."],
    placeholder: ["Filter files", "Filter placeholder", "Hint in the file tree's filter box."],
    summary: ["{root}/", "Summary", "Line under the heading; {root} is the workspace folder."],
    loading: ["Reading the folder…", "Loading", "Summary until the first read of the tree is in."],
    match: ["1 file matches", "One match", "Summary while a filter is typed and one file matches."],
    matches: [
      "{n} files match",
      "Match count",
      "Summary while a filter is typed; {n} files, a trailing + says the list was cut.",
    ],
    changed: ["{n} changed", "Changed count", "Added to the summary in a git repository; {n}."],
    clean: ["no changes", "No changes", "Added to the summary when git sees no change."],
    searching: ["Searching", "Searching", "Summary while the typed filter has no answer yet."],
    noStatus: [
      "git markers unavailable",
      "No git status",
      "Added to the summary when git status fails or takes too long; ignore rules still apply.",
    ],
    cut: ["list cut", "Cut tree", "Added to the summary when the tree stops at its row limit."],
    empty: [
      "Nothing to list here (check the hidden files and ignore settings).",
      "Empty folder",
      "Shown when the tree has nothing to list.",
    ],
    noMatch: ['No file matches "{filter}".', "No match", "Shown when the filter finds nothing."],
    moreHere: [
      "\u2026 {n} more here (narrow with the filter)",
      "Cut folder",
      "Row in a folder that lists only its first entries; {n} entries left.",
    ],
    attach: ["Attach", "Attach button", "Puts the selected file in the message as @path."],
    open: ["Open", "Open button", "Opens the selected file in the editor pane."],
    review: ["Review", "Review button", "Shows the selected file's changes on the review page."],
    copy: ["Copy path", "Copy button", "Copies the selected file's path."],
    refresh: ["Refresh", "Refresh button", "Reads the folders and git again."],
    collapse: ["Collapse all", "Collapse button", "Closes every opened folder."],
    attached: ["Attached {path}", "Attached text", "Said after Attach; {path}."],
    noEditor: [
      "There is no editor to open it in; turn on the panes package.",
      "No editor text",
      "Said when Edit finds no editor pane because the panes package is off.",
    ],
    gone: ["{path} is not inside the workspace.", "Refused text", "Said when a path is refused."],
  },
);

const enabled = boolSetting({
  id: "explorer.enabled",
  default: true,
  description: "Offer /files, the file tree with git markers.",
  ui: ui("Enable file explorer"),
});
const sidebar = boolSetting({
  id: "explorer.sidebar",
  default: false,
  description: "Keep the file tree in the left sidebar (where it is wide enough to show).",
  ui: ui("File tree in the sidebar"),
});
const showHidden = boolSetting({
  id: "explorer.showHidden",
  default: false,
  description: "List names that start with a dot (git's own folder is never listed).",
  ui: ui("Show hidden files"),
});
const respectGitignore = boolSetting({
  id: "explorer.respectGitignore",
  default: true,
  description: "Leave out what git ignores, inside a git repository.",
  ui: ui("Hide git-ignored files"),
});
const ignore = textSetting({
  id: "explorer.ignore",
  default: "node_modules,.DS_Store",
  empty: true,
  description:
    "Comma-separated names or paths never listed. * and ? match inside a name, ** across folders; a pattern without / is a name at any depth.",
  ui: ui("Ignored names"),
});
const sort = choiceSetting({
  id: "explorer.sort",
  default: "name",
  options: EXPLORER_SORTS,
  description: "Order of entries: name, modified (newest first) or size (largest first).",
  ui: ui("Sort entries by"),
});
const foldersFirst = boolSetting({
  id: "explorer.foldersFirst",
  default: true,
  description: "List folders before files.",
  ui: ui("Folders first"),
});
const maxDepth = intSetting({
  id: "explorer.maxDepth",
  default: 8,
  min: 1,
  max: 16,
  description: "How deep folders open.",
  ui: ui("Deepest folder"),
});
const maxEntries = intSetting({
  id: "explorer.maxEntries",
  default: 500,
  min: 50,
  max: 5000,
  description: "Entries listed per folder; the rest are counted.",
  ui: ui("Entries per folder"),
});
const rowsShown = intSetting({
  id: "explorer.rowsShown",
  default: 40,
  min: 5,
  max: 200,
  description: "Rows the sidebar tree shows before it scrolls.",
  ui: ui("Rows drawn"),
});
const width = intSetting({
  id: "explorer.width",
  default: 80,
  min: 30,
  max: 200,
  description:
    "Columns the /files sheet takes on a window that has room (a phone gets a full-width sheet).",
  ui: ui("Sheet width"),
});
const markers = boolSetting({
  id: "explorer.markers",
  default: true,
  description: "Draw git status markers (a closed folder with a change inside shows a dot).",
  ui: ui("Git markers"),
});
const markerStyle = choiceSetting({
  id: "explorer.markerStyle",
  default: "letters",
  options: EXPLORER_MARKER_STYLES,
  description: "Letters (M A ?) or symbols for the git markers.",
  ui: ui("Marker style"),
});
const highlightAgent = boolSetting({
  id: "explorer.highlightAgent",
  default: true,
  description: "Mark the files the agent edited in this session, and the folders above them.",
  ui: ui("Mark the agent's edits"),
});
const glyph = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `explorer.${key}`,
    default: value,
    empty: true,
    description,
    ui: ui(label),
  });
const agentGlyph = glyph(
  "agentGlyph",
  "\u25c6",
  "Agent mark",
  "Drawn after a file the agent edited.",
);
const openGlyph = glyph("openGlyph", "\u25be", "Open folder caret", "Caret of an opened folder.");
const closedGlyph = glyph(
  "closedGlyph",
  "\u25b8",
  "Closed folder caret",
  "Caret of a closed folder.",
);

export const EXPLORER_SETTINGS = [
  enabled,
  sidebar,
  showHidden,
  respectGitignore,
  ignore,
  sort,
  foldersFirst,
  maxDepth,
  maxEntries,
  rowsShown,
  width,
  markers,
  markerStyle,
  highlightAgent,
  agentGlyph,
  openGlyph,
  closedGlyph,
  ...Object.values(TEXT),
] as const;

export type ExplorerConfig = TextValues<typeof TEXT> & {
  readonly enabled: boolean;
  readonly sidebar: boolean;
  readonly showHidden: boolean;
  readonly respectGitignore: boolean;
  readonly ignore: readonly string[];
  readonly sort: (typeof EXPLORER_SORTS)[number];
  readonly foldersFirst: boolean;
  readonly maxDepth: number;
  readonly maxEntries: number;
  readonly rowsShown: number;
  readonly width: number;
  readonly markers: boolean;
  readonly markerStyle: (typeof EXPLORER_MARKER_STYLES)[number];
  readonly highlightAgent: boolean;
  readonly agentGlyph: string;
  readonly openGlyph: string;
  readonly closedGlyph: string;
};

export function explorerConfig(get: ReadSetting): ExplorerConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(enabled),
    sidebar: get(sidebar),
    showHidden: get(showHidden),
    respectGitignore: get(respectGitignore),
    ignore: commaList(get(ignore)),
    sort: get(sort),
    foldersFirst: get(foldersFirst),
    maxDepth: get(maxDepth),
    maxEntries: get(maxEntries),
    rowsShown: get(rowsShown),
    width: get(width),
    markers: get(markers),
    markerStyle: get(markerStyle),
    highlightAgent: get(highlightAgent),
    agentGlyph: get(agentGlyph),
    openGlyph: get(openGlyph),
    closedGlyph: get(closedGlyph),
  };
}
