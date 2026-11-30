import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Prompt history" } as const;

const SCOPES = ["session", "all"] as const;
const WALKS = ["edge", "empty"] as const;
const INSERTS = ["replace", "append"] as const;
const BUTTONS = ["always", "last", "off"] as const;

const startScope = choiceSetting({
  id: "promptHistory.scope",
  default: "session",
  options: SCOPES,
  description:
    "Where the prompt search starts: this session's prompts, or the prompts of every session. The search key switches between them.",
  ui: { ...UI, label: "Search starts in" },
});
const walk = choiceSetting({
  id: "promptHistory.walk",
  default: "edge",
  options: WALKS,
  description:
    "When Up and Down walk through earlier prompts: on the first or last line of the composer, or only while the composer is empty (or already walking).",
  ui: { ...UI, label: "Up/Down walks history" },
});
const insert = choiceSetting({
  id: "promptHistory.insert",
  default: "replace",
  options: INSERTS,
  description:
    "What choosing a prompt in the search does to the composer text: replace it, or add the prompt after it.",
  ui: { ...UI, label: "Choosing a prompt" },
});
const maxResults = intSetting({
  id: "promptHistory.maxResults",
  default: 8,
  min: 1,
  max: 50,
  description: "Prompts listed at once in the search.",
  ui: { ...UI, label: "Rows listed" },
});
const previewRows = intSetting({
  id: "promptHistory.previewRows",
  default: 5,
  min: 0,
  max: 30,
  description: "Lines of the highlighted prompt shown under the list; 0 hides the preview.",
  ui: { ...UI, label: "Preview lines" },
});
const width = intSetting({
  id: "promptHistory.width",
  default: 88,
  min: 40,
  max: 200,
  description: "Width of the prompt search in columns; a narrower terminal shrinks it to fit.",
  ui: { ...UI, label: "Search width" },
});
const searchSaved = boolSetting({
  id: "promptHistory.searchSaved",
  default: true,
  description:
    "Search the saved messages of other sessions when the search covers every session. Off searches only the sessions loaded now.",
  ui: { ...UI, label: "Search saved sessions" },
});
const cancelKey = textSetting({
  id: "promptHistory.cancelKey",
  default: "escape",
  empty: true,
  description:
    "The key that stops editing a past message from inside the composer (e.g. escape or ctrl+g). Empty leaves only the Cancel button and command.",
  ui: { ...UI, label: "Cancel editing key" },
});
const editButton = choiceSetting({
  id: "promptHistory.editButton",
  default: "always",
  options: BUTTONS,
  description:
    "Where the Edit button shows on your messages: every message, only the latest, or nowhere (the edit command and key still work).",
  ui: { ...UI, label: "Edit button" },
});

const TEXT = textTable("promptHistory", UI, {
  searchTitle: ["Prompt history", "Search title", "Heading of the prompt search."],
  searchPlaceholder: ["Search your earlier prompts", "Search hint", "Hint in the search field."],
  scopeSession: [
    "This session",
    "Session scope name",
    "Names the search of this session's prompts.",
  ],
  scopeAll: ["All sessions", "All scope name", "Names the search of every session's prompts."],
  hints: [
    "Enter insert · {key} switch scope · Esc close",
    "Key hints",
    "Line under the search; {key} is the key that opens it, which also switches the scope.",
  ],
  empty: ["No matching prompts", "Empty text", "Shown when nothing matches the search."],
  loading: [
    "Searching saved sessions…",
    "Loading text",
    "Shown while saved sessions are searched.",
  ],
  searchFailed: [
    "Could not search saved sessions: {reason}",
    "Search failure text",
    "Shown under the search when the saved sessions could not be searched; {reason} is the runtime's words.",
  ],
  previewHeading: [
    "Full prompt",
    "Preview heading",
    "Heading above the preview of the highlighted prompt.",
  ],
  savedMark: ["saved", "Saved mark", "Marks a prompt found in a session that is not open."],
  cancelLabel: [
    "Cancel",
    "Cancel button",
    "Label of the button that stops editing a past message.",
  ],
  editLabel: ["Edit", "Edit button", "Label of the button that edits one of your messages."],
  editBanner: [
    "Editing message {n} - {send} resends as a new branch, {cancel} cancels",
    "Editing banner",
    "Shown above the composer while a past message is edited; {n} is its number, {send} and {cancel} the keys.",
  ],
  editEmpty: [
    "Write the new message before resending",
    "Empty edit notice",
    "Shown when an edited message is sent with no text.",
  ],
  editNothing: [
    "There is no message of yours to edit yet",
    "Nothing to edit",
    "Notice when the edit command finds no message of yours.",
  ],
  resendFailed: [
    "Could not resend: {reason}",
    "Resend failure",
    "Shown when the new branch could not be made; {reason} is the runtime's words.",
  ],
});

export const PROMPT_HISTORY_SETTINGS = [
  startScope,
  walk,
  insert,
  maxResults,
  previewRows,
  width,
  searchSaved,
  editButton,
  cancelKey,
  ...Object.values(TEXT),
] as const;

export type PromptHistoryConfig = TextValues<typeof TEXT> & {
  readonly scope: (typeof SCOPES)[number];
  readonly walk: (typeof WALKS)[number];
  readonly insert: (typeof INSERTS)[number];
  readonly maxResults: number;
  readonly previewRows: number;
  readonly width: number;
  readonly searchSaved: boolean;
  readonly editButton: (typeof BUTTONS)[number];
  readonly cancelKey: string;
};

export function promptHistoryConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PromptHistoryConfig {
  return {
    ...textValues(TEXT, get),
    scope: get(startScope),
    walk: get(walk),
    insert: get(insert),
    maxResults: get(maxResults),
    previewRows: get(previewRows),
    width: get(width),
    searchSaved: get(searchSaved),
    editButton: get(editButton),
    cancelKey: get(cancelKey),
  };
}
