import { boolSetting, choiceSetting, intSetting, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Review changes" } as const;

const REVIEW_TEXT = textTable("changesReview", UI, {
  title: ["Review changes", "Title", "Heading of the page that reviews the session's changes."],
  summary: [
    "{files} files  +{added} -{removed}  ·  {kept} of {hunks} changes kept",
    "Summary line",
    "Totals under the title; {files}, {added}, {removed}, {hunks} and {kept}.",
  ],
  empty: [
    "No file has been changed in this session yet.",
    "Empty text",
    "Shown when the session changed no file.",
  ],
  filesHeading: ["Files", "Files heading", "Heading of the file list."],
  fileRow: ["{path}", "File name", "The file's name in the list; {path}."],
  fileCounts: [
    "+{added} -{removed}",
    "File counts",
    "The lines a file gained and lost, at the end of its row in the list; {added} and {removed}.",
  ],
  fileDone: ["done", "File done mark", "Shown on a file whose changes are all decided."],
  hunkHeading: [
    "Change {n} of {total}",
    "Change heading",
    "Heading of one change; {n}, {total}, {added} and {removed}.",
  ],
  keptStatus: ["Kept", "Kept status", "Shown on a change the person kept."],
  revertedStatus: [
    "Reverted",
    "Reverted status",
    "Shown on a change whose revert was confirmed and written.",
  ],
  revertFailedStatus: [
    "Revert refused: {reason}",
    "Revert refused status",
    "Shown when the file refused the revert; {reason}.",
  ],
  keptHidden: [
    "Kept: {path} change {n}",
    "Kept row",
    "One line standing for a kept change when kept changes are folded; {path} and {n}.",
  ],
  keepLabel: ["Keep", "Keep button", "Marks a change as reviewed and wanted."],
  unkeepLabel: ["Undo keep", "Undo keep button", "Takes the keep mark off a change."],
  revertLabel: [
    "Revert",
    "Revert button",
    "Undoes this one change in the file, after a second press confirms it.",
  ],
  copyLabel: ["Copy", "Copy button", "Copies the change as a diff."],
  openLabel: ["Open", "Open button", "Shows the file at this change in the editor."],
  reworkLabel: [
    "Ask to rework",
    "Rework button",
    "Puts a request about this change into the prompt.",
  ],
  close: ["Close", "Close button", "Closes the page."],
  copied: ["Copied the change.", "Copied notice", "Shown after a change was copied."],
  opened: ["Opened {path}.", "Opened notice", "Shown after a file was sent to the editor; {path}."],
  noEditor: [
    "There is no editor to open it in; turn on the panes package.",
    "No editor notice",
    "Shown when Open finds no editor pane because the panes package is off.",
  ],
  reworkInserted: [
    "The change is in the prompt; say what should be different and send it.",
    "Rework notice",
    "Shown after a change was put into the prompt.",
  ],
  revertNoPlace: [
    "This change has no surrounding text to find it by; it cannot be reverted safely.",
    "Revert no-place notice",
    "Shown for a change made of removed lines only, which has nothing to locate it in the file.",
  ],
  revertWholeFile: [
    "This edit replaced the whole file without keeping the old text, so it cannot be reverted here.",
    "Revert whole-file notice",
    "Shown for an edit that stated only the file's new text.",
  ],
  revertConfirm: [
    "Revert this change in {path}? Press {key} again to write the file; anything else cancels.",
    "Revert confirm notice",
    "Shown after the first press of revert; {path} and {key} (the revert key).",
  ],
  revertChanged: [
    "the file changed while you decided. Nothing was written.",
    "Revert stale notice",
    "Shown after the confirming press when the file is no longer what the first press saw; follows the file's name.",
  ],
  revertNote: [
    "I reverted this change: the file no longer contains it. Do not make it again unless asked.",
    "Revert note",
    "The note the next prompt carries after a revert, so the agent knows (needs annotate.enabled).",
  ],
  disabled: [
    "{action} is turned off in settings.",
    "Action off notice",
    "Shown when a key runs an action the settings turned off; {action}.",
  ],
  reworkPrompt: [
    "Please rework this change in {path}{line}:\n\n```diff\n{hunk}\n```\n\nWhat should be different: ",
    "Rework prompt",
    "Text put into the prompt; {path}, {line} (` at line N`, or empty) and {hunk} (the diff).",
  ],
  hints: [
    "{nextFile}/{prevFile} file  {nextHunk}/{prevHunk} change  {keep} keep  {revert} revert  {copy} copy  {open} open  {rework} rework  {annotate} annotate  Esc close",
    "Hints",
    "Key hints at the bottom of the page; {keep}, {revert} and the other names become the keys set for them.",
  ],
  keyNextFile: ["n", "Next file key", "Selects the next changed file."],
  keyPrevFile: ["p", "Previous file key", "Selects the previous changed file."],
  keyNextHunk: [
    "j",
    "Next change key",
    "Selects the next change; at the end of a file, the next file.",
  ],
  keyPrevHunk: ["k", "Previous change key", "Selects the previous change."],
  keyKeep: ["y", "Keep key", "Keeps or un-keeps the selected change."],
  keyRevert: ["r", "Revert key", "Asks to revert the selected change."],
  keyCopy: ["c", "Copy key", "Copies the selected change."],
  keyOpen: ["o", "Open key", "Opens the selected change's file in the editor."],
  keyAnnotate: ["m", "Annotate key", "Opens the note editor on the selected change."],
  keyRework: ["a", "Rework key", "Puts the selected change into the prompt to be reworked."],
  compactActionLabel: [
    "{key}",
    "Compact action label",
    "What an action button shows when the changes are too narrow for words; {key} is the action's key.",
  ],
});

const enabled = boolSetting({
  id: "changesReview.enabled",
  default: true,
  description: "Offer the Review changes page (/changes and the sidebar list).",
  ui: { ...UI, label: "Review page" },
});
const layout = choiceSetting({
  id: "changesReview.layout",
  default: "auto",
  options: ["auto", "unified", "split"] as const,
  description:
    "How a change is drawn: one column, old and new side by side, or side by side only when wide enough.",
  ui: { ...UI, label: "Diff layout" },
});
const splitMinColumns = intSetting({
  id: "changesReview.splitMinColumns",
  default: 120,
  min: 40,
  max: 400,
  description: "Terminal width from which the automatic layout draws old and new side by side.",
  ui: { ...UI, label: "Side by side from" },
});
const context = intSetting({
  id: "changesReview.context",
  default: 3,
  min: 0,
  max: 50,
  description: "Unchanged lines shown around each change; longer runs fold.",
  ui: { ...UI, label: "Context lines" },
});
const showFileList = boolSetting({
  id: "changesReview.showFileList",
  default: true,
  description: "Show the list of changed files beside the changes.",
  ui: { ...UI, label: "File list" },
});
const fileListWidth = intSetting({
  id: "changesReview.fileListWidth",
  default: 34,
  min: 16,
  max: 100,
  description: "Columns the file list takes.",
  ui: { ...UI, label: "File list width" },
});
const stackedListRows = intSetting({
  id: "changesReview.stackedListRows",
  default: 6,
  min: 2,
  max: 40,
  description:
    "Rows the file list takes above the changes on a narrow window, heading included, before it scrolls.",
  ui: { ...UI, label: "Stacked list rows" },
});
const foldKept = boolSetting({
  id: "changesReview.foldKept",
  default: false,
  description: "Fold a kept change to one line so what is left to review stands out.",
  ui: { ...UI, label: "Fold kept changes" },
});
const openAtLine = boolSetting({
  id: "changesReview.openAtLine",
  default: true,
  description: "Open the editor at the first line of the change instead of the top of the file.",
  ui: { ...UI, label: "Open at the change" },
});
const compactActionsBelow = intSetting({
  id: "changesReview.compactActionsBelow",
  default: 80,
  min: 0,
  max: 400,
  description:
    "Width in columns of the changes below which the action buttons show their key instead of words, so they stay on one line. 0 never.",
  ui: { ...UI, label: "Compact actions below" },
});
const allow = (id: string, label: string, description: string) =>
  boolSetting({ id: `changesReview.${id}`, default: true, description, ui: { ...UI, label } });
const allowKeep = allow("allowKeep", "Keep action", "Offer keeping a change.");
const allowRevert = allow("allowRevert", "Revert action", "Offer reverting a change.");
const allowCopy = allow("allowCopy", "Copy action", "Offer copying a change.");
const allowOpen = allow("allowOpen", "Open action", "Offer opening a change in the editor.");
const allowAnnotate = allow(
  "allowAnnotate",
  "Annotate action",
  "Offer pinning a note to a change (also needs annotate.enabled).",
);
const allowRework = allow(
  "allowRework",
  "Rework action",
  "Offer asking the agent to rework a change.",
);

export const CHANGES_REVIEW_SETTINGS = [
  ...Object.values(REVIEW_TEXT),
  enabled,
  layout,
  splitMinColumns,
  context,
  showFileList,
  fileListWidth,
  stackedListRows,
  foldKept,
  openAtLine,
  compactActionsBelow,
  allowKeep,
  allowRevert,
  allowCopy,
  allowOpen,
  allowRework,
  allowAnnotate,
];

export type ChangesReviewConfig = TextValues<typeof REVIEW_TEXT> & {
  readonly enabled: boolean;
  readonly layout: "auto" | "unified" | "split";
  readonly splitMinColumns: number;
  readonly context: number;
  readonly showFileList: boolean;
  readonly fileListWidth: number;
  readonly stackedListRows: number;
  readonly foldKept: boolean;
  readonly openAtLine: boolean;
  readonly compactActionsBelow: number;
  readonly allowKeep: boolean;
  readonly allowRevert: boolean;
  readonly allowCopy: boolean;
  readonly allowOpen: boolean;
  readonly allowRework: boolean;
  readonly allowAnnotate: boolean;
};

export function changesReviewConfig(get: ReadSetting): ChangesReviewConfig {
  return {
    ...textValues(REVIEW_TEXT, get),
    enabled: get(enabled),
    layout: get(layout),
    splitMinColumns: get(splitMinColumns),
    context: get(context),
    showFileList: get(showFileList),
    fileListWidth: get(fileListWidth),
    stackedListRows: get(stackedListRows),
    foldKept: get(foldKept),
    openAtLine: get(openAtLine),
    compactActionsBelow: get(compactActionsBelow),
    allowKeep: get(allowKeep),
    allowRevert: get(allowRevert),
    allowCopy: get(allowCopy),
    allowOpen: get(allowOpen),
    allowRework: get(allowRework),
    allowAnnotate: get(allowAnnotate),
  };
}
