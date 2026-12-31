import { boolSetting, choiceSetting, intSetting, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import { LIBRARY_DELETE_TEXT } from "./library-delete.ts";
import { LIBRARY_TOOLBAR_TEXT } from "./library-toolbar.ts";
import { libraryGroupByRepository } from "./library-group.ts";

const UI = { tab: "Interface", group: "Session library" } as const;

const LIBRARY_ORDERS = ["recent", "title"] as const;
const LIBRARY_VIEWS = ["active", "archived", "all"] as const;
const LIBRARY_SCOPES = ["profile", "all"] as const;
const LIBRARY_TITLES = ["model", "local", "off"] as const;

const LIBRARY_TEXT = textTable("library", UI, {
  title: ["Sessions", "Title", "Heading of the session library."],
  close: ["Close", "Close button", "Label of the button that closes the library."],
  placeholder: ["Search sessions", "Search hint", "Hint in the library's search field."],
  noMatches: ["No session matches", "No matches", "Shown when the search finds nothing."],
  noSessions: [
    "Start one with {newSession}. It is listed here once you have.",
    "No sessions",
    "Sentence under the empty title when the view holds no session and nothing is being searched.",
  ],
  noSessionsTitle: [
    "No sessions yet",
    "No sessions title",
    "Title of the empty library, above the sentence on how to start a session.",
  ],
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
    "{shown} of {total}  |  {view}  |  by {order}  |  {scope}",
    "Summary",
    "Line under the search; {shown}, {total}, {view}, {order} and {scope} are filled in. The scope shows as a chip that switches it on a click.",
  ],
  scopeProfile: [
    "this profile",
    "Profile scope name",
    "Name of the list of the open profile's sessions.",
  ],
  scopeAll: [
    "all profiles",
    "All profiles scope name",
    "Name of the list of every profile's sessions.",
  ],
  keyScope: [
    "alt+shift+s",
    "Profile scope key",
    "Switches between this profile's sessions and every profile's.",
  ],
  switchConfirm: [
    "{title} belongs to another profile; opening it switches to that profile. Press Enter to open it, Esc to stay.",
    "Profile switch question",
    "Shown when a session of another profile is opened; {title} is its name.",
  ],
  privateMark: ["private", "Private mark", "Mark beside a private session; empty shows none."],
  profileDeletedMark: [
    "profile deleted",
    "Deleted-profile mark",
    "Mark beside a session whose profile was deleted; empty shows none.",
  ],
  profileGone: [
    "{title} ran under a profile that was deleted. It stays listed to read, but cannot be opened.",
    "Deleted-profile refusal",
    "Shown when a session of a deleted profile is opened; {title} is its name.",
  ],
  renaming: ["Rename", "Rename prompt", "Shown before the field while renaming a session."],
  hints: [
    "Enter open  {preview} preview  {pin} pin  {archive} archive  {delete} delete  {deleteAll} delete all  {rename} rename  {sort} sort  {mark} mark  {admissions} admissions  {search} find  {scope} profiles  Tab view  Esc close",
    "Hints",
    "Key hints at the bottom of the library; {preview}, {pin} and the other names become the keys set for them.",
  ],
  hintsZen: [
    "Enter open  {preview} preview  {pin} pin  {archive} archive  {delete} delete  {deleteAll} delete all  {rename} rename  {sort} sort  {mark} mark  {admissions} admissions  {search} find  {scope} profiles  Tab view",
    "Hints, Zen",
    "Key hints at the bottom of Zen's session list; its header already says Esc close.",
  ],
  keyPin: ["ctrl+t", "Pin key", "Pins or unpins the selected session."],
  keyArchive: ["ctrl+d", "Archive key", "Archives or restores the selected session."],
  keyRename: ["ctrl+r", "Rename key", "Starts renaming the selected session."],
  keySort: ["ctrl+s", "Sort key", "Switches between most recent first and by title."],
  keyMark: ["ctrl+b", "Mark key", "Marks or unmarks the selected session for a change to several."],
  keyMarkAll: ["alt+shift+a", "Mark all key", "Marks every listed session, or clears the marks."],
  keyAdmissions: [
    "ctrl+o",
    "Admissions key",
    "Browses the saved admissions of the selected session.",
  ],
  keySearch: ["ctrl+f", "Message search key", "Searches the saved messages of every session."],
  keyPreview: [
    "alt+p",
    "Preview key",
    "Shows or hides the preview of the selected session; in the saved lists, the metadata of the selected admission.",
  ],
  capNew: ["New", "Zen new cap", "Zen's button that starts a new session."],
  capAdmissions: [
    "Admissions",
    "Zen admissions cap",
    "Zen's button that browses the admissions of the selected session.",
  ],
  capFind: ["Find", "Zen find cap", "Zen's button that searches the saved messages."],
  capDelete: [
    "Delete",
    "Zen delete cap",
    "Zen's button that deletes the selected or marked sessions.",
  ],
  previewLabel: [
    "Preview",
    "Preview button",
    "Label of the button that shows or hides the preview.",
  ],
  previewLoading: [
    "Loading the conversation",
    "Preview loading",
    "Shown in the preview while its messages are read.",
  ],
  previewEmpty: [
    "This session has no stored messages",
    "Preview empty",
    "Shown in the preview when the selected session has no stored messages.",
  ],
  marked: ["☑", "Marked mark", "Checkbox before a session marked for a change to several."],
  unmarked: ["☐", "Unmarked mark", "Checkbox before a session that is not marked."],
  hintsMarked: [
    "{count} marked  {pin} pin  {archive} archive  {delete} delete  {rename} name  {mark} mark  {markAll} clear  Esc close",
    "Hints while marking",
    "Key hints while sessions are marked; {count} is how many, the other names the keys set for them.",
  ],
  bulkResult: [
    "{done} updated, {failed} failed",
    "Several-change result",
    "Notice after a change to several sessions; {done} and {failed} are counts.",
  ],
  filtering: [
    "Filtering saved sessions",
    "Filtering text",
    "Shown while the runtime filters sessions by profile or state.",
  ],
  bulkFailure: [
    "{title}: {reason}",
    "Several-change failure",
    "Line for each session a change to several could not update; {title} and {reason} are filled in.",
  ],
  admissionsTitle: [
    "Admissions of {title}",
    "Admissions heading",
    "Heading of the saved admissions of one session; {title} is its name.",
  ],
  admissionRow: [
    "#{sequence}  {completion}  {profile}",
    "Admission row",
    "One saved admission; {sequence}, {completion} and {profile} are filled in.",
  ],
  completed: ["completed", "Completed name", "Name of an admission that finished."],
  incomplete: ["incomplete", "Incomplete name", "Name of an admission that did not finish."],
  admissionsEmpty: [
    "This session has no saved admissions",
    "No admissions",
    "Shown when a session has no saved admissions.",
  ],
  previewUnavailable: [
    "The runtime has no metadata for this admission",
    "Preview unavailable",
    "Shown when an admission's metadata cannot be read.",
  ],
  hintsRecorded: [
    "Enter open  {preview} preview  PageDown more  Esc back",
    "Hints for saved lists",
    "Key hints in the admission browser and saved-message search.",
  ],
  searchTitle: ["Saved messages", "Search heading", "Heading of the saved-message search."],
  searchPlaceholder: [
    "Search saved messages",
    "Message search hint",
    "Hint in the field while searching saved messages.",
  ],
  searchEmpty: ["No saved message matches", "No message matches", "Shown when nothing matches."],
  searchHit: [
    "{kind}  {excerpt}",
    "Message hit",
    "One saved message found; {kind}, {excerpt}, {session} and {sequence} are filled in.",
  ],
  userKind: ["you", "User name", "Name of a message the user wrote, in search results."],
  assistantKind: [
    "assistant",
    "Assistant name",
    "Name of an assistant message, in search results.",
  ],
  filterProfile: [
    "profile:",
    "Profile filter word",
    "Typed in the search to list one profile's sessions.",
  ],
  filterState: [
    "state:",
    "State filter word",
    "Typed in the search, then pending, outcome-unknown, completed or terminal.",
  ],
  filterPinned: [
    "is:pinned",
    "Pinned filter word",
    "Typed in the search to list pinned sessions only.",
  ],
  filterFailed: [
    "Could not filter saved sessions: {reason}",
    "Filter failure",
    "Shown when the runtime cannot filter sessions; {reason} is its words.",
  ],
  recent: ["recent", "Recent order name", "Name of the most-recent-first order."],
  byTitle: ["title", "Title order name", "Name of the by-title order."],
  active: ["active", "Active view name", "Name of the view without archived sessions."],
  archivedView: ["archived", "Archived view name", "Name of the view of archived sessions."],
  all: ["all", "All view name", "Name of the view of every session."],
});

const libraryOrder = choiceSetting({
  id: "library.order",
  default: "recent",
  options: LIBRARY_ORDERS,
  description: "Order of the library when it opens; pinned sessions always come first.",
  ui: { ...UI, label: "Order" },
});
const libraryView = choiceSetting({
  id: "library.view",
  default: "active",
  options: LIBRARY_VIEWS,
  description: "Which sessions the library lists when it opens.",
  ui: { ...UI, label: "View" },
});

const libraryScope = choiceSetting({
  id: "library.scope",
  default: "profile",
  options: LIBRARY_SCOPES,
  description:
    "Which profiles' sessions the library lists when it opens: the open profile's, or every profile's. A key in the library switches between them.",
  ui: { ...UI, label: "Profiles listed" },
});

const libraryTitles = choiceSetting({
  id: "library.titles",
  default: "model",
  options: LIBRARY_TITLES,
  description:
    "How a session you did not name gets its name. model: after its first reply the fast model role (the profile's own model and account unless you bound that role) is asked for a short title (one small extra request per session; it sends your first message and the start of the reply to that provider). local: cut from your first message on this computer, nothing is sent. off: leave it untitled. A name you set always wins, and a failed or slow model request falls back to local.",
  ui: { ...UI, label: "Name sessions" },
});
const libraryAutoTitleLength = intSetting({
  id: "library.autoTitleLength",
  default: 48,
  min: 10,
  max: 60,
  description:
    "Longest automatic session title, in characters; a longer first message is cut with an ellipsis.",
  ui: { ...UI, label: "Automatic title length" },
});
const libraryTitleRefreshAfterPrompts = intSetting({
  id: "library.titleRefreshAfterPrompts",
  default: 0,
  min: 0,
  max: 100,
  description:
    "After this many further prompts in a session the model named, the fast role is asked whether the title still fits the recent exchange (one small extra request, sending the last message and reply to that provider); the title is replaced only when it has drifted. 0 never asks. A name you set or cleared is never touched. Needs Name sessions on model.",
  ui: { ...UI, label: "Recheck title after prompts" },
});
const libraryPreview = boolSetting({
  id: "library.preview",
  default: false,
  description:
    "Show a preview of the selected session beside the list when the screen is wide enough. On a narrow screen the preview key shows it below the list.",
  ui: { ...UI, label: "Preview beside the list" },
});
const libraryWidth = intSetting({
  id: "library.width",
  default: 80,
  min: 40,
  max: 240,
  description: "Width, in columns, of the session library's column.",
  ui: { ...UI, label: "Library width" },
});
const libraryMinimalWidth = intSetting({
  id: "library.minimalWidth",
  default: 75,
  min: 40,
  max: 240,
  description: "Width, in columns, of the session library's column in the minimal layout.",
  ui: { ...UI, label: "Library width (minimal)" },
});
const libraryPreviewWidth = intSetting({
  id: "library.previewWidth",
  default: 100,
  min: 40,
  max: 400,
  description:
    "Screen width, in columns, from which the preview sits beside the list instead of below it.",
  ui: { ...UI, label: "Side preview from width" },
});
const libraryPreviewMessages = intSetting({
  id: "library.previewMessages",
  default: 6,
  min: 1,
  max: 50,
  description: "How many of the session's last messages the preview shows.",
  ui: { ...UI, label: "Preview messages" },
});
const libraryPreviewChars = intSetting({
  id: "library.previewChars",
  default: 200,
  min: 20,
  max: 2000,
  description: "How much of each message the preview shows before cutting it with an ellipsis.",
  ui: { ...UI, label: "Preview message length" },
});

const libraryAllowDelete = boolSetting({
  id: "library.allowDelete",
  default: true,
  description:
    "Show the delete buttons and keys in the session library. Off, sessions can only be archived.",
  ui: { ...UI, label: "Allow deleting sessions" },
});
const libraryConfirmDelete = boolSetting({
  id: "library.confirmDelete",
  default: true,
  description:
    "Ask before deleting the selected or marked sessions. Deleting every listed session always asks.",
  ui: { ...UI, label: "Confirm deleting" },
});

export const LIBRARY_SETTINGS = [
  ...Object.values(LIBRARY_TEXT),
  ...Object.values(LIBRARY_DELETE_TEXT),
  ...Object.values(LIBRARY_TOOLBAR_TEXT),
  libraryOrder,
  libraryView,
  libraryGroupByRepository,
  libraryScope,
  libraryTitles,
  libraryAutoTitleLength,
  libraryTitleRefreshAfterPrompts,
  libraryWidth,
  libraryMinimalWidth,
  libraryPreview,
  libraryPreviewWidth,
  libraryPreviewMessages,
  libraryPreviewChars,
  libraryAllowDelete,
  libraryConfirmDelete,
] as const;

export type LibraryConfig = TextValues<typeof LIBRARY_TEXT> &
  TextValues<typeof LIBRARY_DELETE_TEXT> &
  TextValues<typeof LIBRARY_TOOLBAR_TEXT> & {
    readonly order: (typeof LIBRARY_ORDERS)[number];
    readonly view: (typeof LIBRARY_VIEWS)[number];
    readonly scope: (typeof LIBRARY_SCOPES)[number];
    readonly titles: (typeof LIBRARY_TITLES)[number];
    readonly autoTitleLength: number;
    readonly titleRefreshAfterPrompts: number;
    readonly width: number;
    readonly minimalWidth: number;
    readonly groupByRepository: boolean;
    readonly preview: boolean;
    readonly previewWidth: number;
    readonly previewMessages: number;
    readonly previewChars: number;
    readonly allowDelete: boolean;
    readonly confirmDelete: boolean;
  };

export function libraryConfig(get: ReadSetting): LibraryConfig {
  return {
    ...textValues(LIBRARY_TEXT, get),
    ...textValues(LIBRARY_DELETE_TEXT, get),
    ...textValues(LIBRARY_TOOLBAR_TEXT, get),
    order: get(libraryOrder),
    view: get(libraryView),
    scope: get(libraryScope),
    titles: get(libraryTitles),
    autoTitleLength: get(libraryAutoTitleLength),
    titleRefreshAfterPrompts: get(libraryTitleRefreshAfterPrompts),
    width: get(libraryWidth),
    minimalWidth: get(libraryMinimalWidth),
    groupByRepository: get(libraryGroupByRepository),
    preview: get(libraryPreview),
    previewWidth: get(libraryPreviewWidth),
    previewMessages: get(libraryPreviewMessages),
    previewChars: get(libraryPreviewChars),
    allowDelete: get(libraryAllowDelete),
    confirmDelete: get(libraryConfirmDelete),
  };
}
