import { textTable } from "../text-table.ts";

const UI = { tab: "Interface", group: "Session library" } as const;

/** The words of the library page's toolbar and rows (same `library.*` settings). */
export const LIBRARY_TOOLBAR_TEXT = textTable("library", UI, {
  markedAscii: [
    "[x]",
    "Marked mark (ASCII)",
    "The marked checkbox when the terminal is limited to ASCII.",
  ],
  unmarkedAscii: [
    "[ ]",
    "Unmarked mark (ASCII)",
    "The unmarked checkbox when the terminal is limited to ASCII.",
  ],
  currentLabel: ["current", "Current badge", "Badge on the session that is open now."],
  newTitle: [
    "New session",
    "New session title",
    "Name of the open session in the list while it has no title and no saved turns.",
  ],
  messagesMeta: [
    "{count} messages",
    "Messages count",
    "First part of a row's second line; {count} is how many messages the session holds.",
  ],
  statePending: ["In progress", "Pending state", "A row's state while its last turn is running."],
  stateUnknown: [
    "Needs attention",
    "Outcome-unknown state",
    "A row's state when its last turn's outcome is not known.",
  ],
  stateCompleted: ["Completed", "Completed state", "A row's state when its last turn finished."],
  stateTerminal: ["Ended", "Terminal state", "A row's state when the session ended."],
  metaSeparator: [" · ", "Row meta separator", "Between the parts of a row's second line."],
  newLabel: [
    "New",
    "New button",
    "Label of the button that starts a new session from the library.",
  ],
  sortLabel: [
    "Sort: {order}",
    "Sort button",
    "Label of the button that switches the order; {order} is the current one.",
  ],
  filterSyntax: [
    "Filter syntax",
    "Filter syntax button",
    "Label of the button that shows how to filter the list.",
  ],
  filterSyntaxHelp: [
    "Type in the search box: profile:work, state:completed, is:pinned. States are pending, outcome-unknown, completed or terminal.",
    "Filter syntax help",
    "Shown under the toolbar once the filter syntax button is pressed.",
  ],
  moreLabel: [
    "More",
    "More button",
    "Label of the button that lists the library's less common actions.",
  ],
  searchSavedLabel: [
    "Search saved messages",
    "Search saved button",
    "Label of the more-menu entry that searches the saved messages.",
  ],
  markedCount: [
    "{count} marked",
    "Marked count",
    "Bar over the list while sessions are marked; {count} is how many.",
  ],
  archiveLabel: [
    "Archive",
    "Archive button",
    "Label of the button that archives the marked sessions.",
  ],
  unrecordedGroup: [
    "No folder",
    "Ungrouped header",
    "Header over the sessions that recorded no folder when sessions are grouped by worktree.",
  ],
  importLabel: [
    "Import",
    "Import button",
    "Label of the button that imports a session file from another tool into the library.",
  ],
  importPrompt: [
    "Import file",
    "Import prompt",
    "Shown before the field while typing the path of the session file to import.",
  ],
  importPlaceholder: [
    "Path to a session file (Claude Code, Codex, OMP or DSH)",
    "Import field hint",
    "Shown in the field while it is empty during an import.",
  ],
  importDone: [
    "Imported {messages} messages as a new session (read the transcript; a new message continues from its text)",
    "Import notice",
    "Shown after a session file was imported; {messages} is how many messages the copy holds.",
  ],
  importFailed: [
    "Could not import: {reason}",
    "Import failure",
    "Shown when a session file could not be imported; {reason} is why.",
  ],
  importUnavailable: [
    "This runtime cannot import sessions",
    "Import unavailable",
    "Shown when the runtime has no session import.",
  ],
});
