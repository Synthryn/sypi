import {
  boolSetting,
  choiceSetting,
  intSetting,
  type SettingDefinition,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import { REPLAY_KEYS } from "./replay-keys.ts";

const GROUP = "Session timeline";
const UI = { tab: "Interface", group: GROUP } as const;

const REPLAY_TONES = ["accent", "success", "warning", "danger", "info", "subtle", "ink"] as const;
export type ReplayTone = (typeof REPLAY_TONES)[number];

const REPLAY_TEXT = textTable("replay", UI, {
  title: ["Session timeline", "Title", "Heading of the timeline page."],
  summary: [
    "Events {events}  ·  Turns {turns}  ·  Tool calls {tools}  ·  Files {files}  ·  Tool time {time}",
    "Summary line",
    "Totals under the title; {events}, {turns}, {tools}, {files} and {time}.",
  ],
  empty: [
    "Nothing has happened in this session yet.",
    "Empty text",
    "Shown when the session has no events.",
  ],
  noMatch: [
    "No event matches the kinds shown.",
    "No match text",
    "Shown when every event of the session is filtered out.",
  ],
  missing: [
    "There is no session {id}.",
    "Missing session notice",
    "Shown when the named session is unknown; {id}.",
  ],
  position: [
    "{n} of {total}",
    "Position",
    "Where the selected event is among those shown; {n} and {total}.",
  ],
  turnLabel: ["Turn {n}", "Turn label", "Marks the first row of a turn; {n}."],
  kindMessage: ["Messages", "Messages filter", "Name of the message events."],
  kindTool: ["Tools", "Tools filter", "Name of the tool call events."],
  kindEdit: ["Edits", "Edits filter", "Name of the file change events."],
  kindApproval: ["Approvals", "Approvals filter", "Name of the approval events."],
  kindError: ["Errors", "Errors filter", "Name of the failure events."],
  userTitle: ["You", "User title", "Row title of a user message, before its first line."],
  assistantTitle: [
    "Reply",
    "Reply title",
    "Row title of an assistant message, before its first line.",
  ],
  approvalTitle: ["Approval", "Approval title", "Row title of an approval, before its first line."],
  errorTitle: ["Failed", "Error title", "Row title of a provider failure."],
  noText: ["(no text)", "No text", "Shown for a message with no text."],
  approved: ["approved", "Approved status", "Status of an approval that was allowed."],
  denied: ["denied", "Denied status", "Status of an approval that was refused."],
  pending: ["waiting", "Waiting status", "Status of an approval nobody answered yet."],
  running: ["running", "Running status", "Status of a tool call still going."],
  durationNone: ["", "No duration", "Shown where a tool call has no measured time."],
  jump: [
    "Show in conversation",
    "Jump button",
    "Closes the timeline and scrolls the conversation to the event.",
  ],
  statsToggle: [
    "Statistics",
    "Statistics button",
    "Switches the side panel between the event and the statistics.",
  ],
  statsTitle: ["Time per tool", "Statistics heading", "Heading of the time-per-tool-kind list."],
  filesTitle: ["Files touched", "Files heading", "Heading of the files list."],
  kindRow: [
    "{kind}  {count}×  {time}",
    "Tool kind row",
    "One tool kind in the statistics; {kind}, {count} and {time}.",
  ],
  fileRow: [
    "{path}  {reads} read  {changes} changed",
    "File row",
    "One file in the statistics; {path}, {reads} and {changes}.",
  ],
  moreFiles: ["… {n} more files", "More files", "Line after the files list when it is cut; {n}."],
  close: ["Close", "Close button", "Closes the page."],
  hints: [
    "{prev}/{next} step  {prevTurn}/{nextTurn} turn  {first}/{last} ends  {messages}/{tools}/{edits}/{approvals}/{errors} kinds  {stats} statistics  {jump} show  Esc close",
    "Hints",
    "Key hints at the bottom of the page; {prev}, {stats} and the other names become the first key set for them.",
  ],
  barFull: ["━", "Duration bar fill", "Glyph of the filled part of a duration bar."],
  barEmpty: ["─", "Duration bar rest", "Glyph of the unfilled part of a duration bar."],
  cell: ["▪", "Scrubber cell", "Glyph of one cell of the scrubber."],
  cursor: ["◆", "Scrubber cursor", "Glyph of the scrubber cell holding the selected event."],
});

const flag = (id: string, value: boolean, label: string, description: string) =>
  boolSetting({ id: `replay.${id}`, default: value, description, ui: { ...UI, label } });
const count = (
  id: string,
  value: number,
  min: number,
  max: number,
  label: string,
  description: string,
) =>
  intSetting({ id: `replay.${id}`, default: value, min, max, description, ui: { ...UI, label } });
const tone = (id: string, value: ReplayTone, label: string) =>
  choiceSetting({
    id: `replay.${id}`,
    default: value,
    options: REPLAY_TONES,
    description: `Colour of ${label.toLowerCase()} in the timeline.`,
    ui: { tab: "Appearance", group: GROUP, label },
  });

const enabled = flag(
  "enabled",
  true,
  "Session timeline",
  "Offer the session timeline page (/timeline).",
);
const layout = choiceSetting({
  id: "replay.layout",
  default: "auto",
  options: ["auto", "side", "stacked"] as const,
  description:
    "Where the event detail goes: beside the list, under it, or beside it only when wide enough.",
  ui: { ...UI, label: "Layout" },
});
const sideMinColumns = count(
  "sideMinColumns",
  110,
  40,
  400,
  "Side by side from",
  "Terminal width from which the automatic layout puts the detail beside the list.",
);
const detailWidth = count(
  "detailWidth",
  56,
  20,
  200,
  "Detail width",
  "Columns of the detail panel beside the list.",
);
const listRows = count(
  "listRows",
  10,
  3,
  60,
  "Stacked list rows",
  "Rows of the event list when the detail goes under it.",
);
const scrubberCells = count(
  "scrubberCells",
  60,
  0,
  120,
  "Scrubber width",
  "Cells of the scrubber strip over the list; 0 hides it.",
);
const barWidth = count(
  "barWidth",
  8,
  0,
  40,
  "Duration bar width",
  "Cells of the duration bar at the end of a tool row; 0 hides the bars.",
);
const previewChars = count(
  "previewChars",
  80,
  8,
  400,
  "Row preview length",
  "Characters of a message shown in its row.",
);
const detailChars = count(
  "detailChars",
  4000,
  100,
  100000,
  "Message detail length",
  "Characters of a message shown in the detail panel.",
);
const maxFiles = count(
  "maxFiles",
  12,
  1,
  200,
  "Files listed",
  "Files the statistics list before it cuts.",
);
const showSummary = flag(
  "showSummary",
  true,
  "Summary line",
  "Show the totals line under the title.",
);
const showDurations = flag(
  "showDurations",
  true,
  "Durations",
  "Show how long a tool call took at the end of its row.",
);
const showMessages = flag(
  "showMessages",
  true,
  "Show messages",
  "Start with message events shown.",
);
const showTools = flag("showTools", true, "Show tool calls", "Start with tool call events shown.");
const showEdits = flag("showEdits", true, "Show edits", "Start with file change events shown.");
const showApprovals = flag(
  "showApprovals",
  true,
  "Show approvals",
  "Start with approval events shown.",
);
const showErrors = flag("showErrors", true, "Show errors", "Start with failure events shown.");
const startOnStats = flag(
  "startOnStats",
  false,
  "Start on statistics",
  "Open the detail panel on the statistics.",
);
const toneMessage = tone("toneMessage", "subtle", "Message events");
const toneTool = tone("toneTool", "accent", "Tool call events");
const toneEdit = tone("toneEdit", "success", "Edit events");
const toneApproval = tone("toneApproval", "warning", "Approval events");
const toneError = tone("toneError", "danger", "Error events");

export const REPLAY_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(REPLAY_TEXT),
  ...Object.values(REPLAY_KEYS),
  enabled,
  layout,
  sideMinColumns,
  detailWidth,
  listRows,
  scrubberCells,
  barWidth,
  previewChars,
  detailChars,
  maxFiles,
  showSummary,
  showDurations,
  showMessages,
  showTools,
  showEdits,
  showApprovals,
  showErrors,
  startOnStats,
  toneMessage,
  toneTool,
  toneEdit,
  toneApproval,
  toneError,
];

export type ReplayConfig = TextValues<typeof REPLAY_TEXT> &
  TextValues<typeof REPLAY_KEYS> & {
    readonly enabled: boolean;
    readonly layout: "auto" | "side" | "stacked";
    readonly sideMinColumns: number;
    readonly detailWidth: number;
    readonly listRows: number;
    readonly scrubberCells: number;
    readonly barWidth: number;
    readonly previewChars: number;
    readonly detailChars: number;
    readonly maxFiles: number;
    readonly showSummary: boolean;
    readonly showDurations: boolean;
    readonly showMessages: boolean;
    readonly showTools: boolean;
    readonly showEdits: boolean;
    readonly showApprovals: boolean;
    readonly showErrors: boolean;
    readonly startOnStats: boolean;
    readonly tones: Readonly<
      Record<"message" | "tool" | "edit" | "approval" | "error", ReplayTone>
    >;
  };

export function replayConfig(get: ReadSetting): ReplayConfig {
  return {
    ...textValues(REPLAY_TEXT, get),
    ...textValues(REPLAY_KEYS, get),
    enabled: get(enabled),
    layout: get(layout),
    sideMinColumns: get(sideMinColumns),
    detailWidth: get(detailWidth),
    listRows: get(listRows),
    scrubberCells: get(scrubberCells),
    barWidth: get(barWidth),
    previewChars: get(previewChars),
    detailChars: get(detailChars),
    maxFiles: get(maxFiles),
    showSummary: get(showSummary),
    showDurations: get(showDurations),
    showMessages: get(showMessages),
    showTools: get(showTools),
    showEdits: get(showEdits),
    showApprovals: get(showApprovals),
    showErrors: get(showErrors),
    startOnStats: get(startOnStats),
    tones: {
      message: get(toneMessage),
      tool: get(toneTool),
      edit: get(toneEdit),
      approval: get(toneApproval),
      error: get(toneError),
    },
  };
}
