import { boolSetting, intSetting, textSetting, sensitive, type ReadSetting } from "../registry.ts";
import {
  APPROVAL_REVIEW_SETTINGS,
  approvalReviewConfig,
  type ApprovalReviewConfig,
} from "./approval-review.ts";

const text = (key: string, value: string, description: string, label: string, empty = true) =>
  textSetting({
    id: `approvals.${key}`,
    default: value,
    empty,
    description,
    ui: { tab: "Labels", group: "Approvals", label },
  });
/** An answer label or the scope line: a repository must not relabel what a button grants. */
const consent = (...args: Parameters<typeof text>) => sensitive(text(...args));

const approvalsEnabled = sensitive(
  boolSetting({
    id: "approvals.enabled",
    default: true,
    description: "Show the approval panel above the composer when the agent asks for permission.",
    ui: { tab: "Appearance", group: "Approvals", label: "Show approval panel" },
  }),
);
const approvalsUnattendedMinutes = sensitive(
  intSetting({
    id: "approvals.unattendedMinutes",
    default: 60,
    min: 0,
    max: 1440,
    description:
      "Minutes a run that waits for an approval keeps waiting while no SyPi window is attached (after you quit and keep it running) before the approval is cancelled and the runtime exits. 0 waits until a window returns.",
    ui: { tab: "Behaviour", group: "Approvals", label: "Wait when unattended (minutes)" },
  }),
);
const approvalsShowArguments = sensitive(
  boolSetting({
    id: "approvals.showArguments",
    default: true,
    description:
      'Show the exact arguments of the request; off shows only the tool and its scope, and "Show all" has to be opened before anything is allowed.',
    ui: { tab: "Appearance", group: "Approvals", label: "Show arguments" },
  }),
);
const approvalsMaxArgumentLines = sensitive(
  intSetting({
    id: "approvals.maxArgumentLines",
    default: 8,
    min: 1,
    max: 200,
    description:
      "Longest list of argument lines drawn; the rest is summarised by the overflow label.",
    ui: { tab: "Appearance", group: "Approvals", label: "Argument lines" },
  }),
);
const approvalsCodeRows = sensitive(
  intSetting({
    id: "approvals.codeRows",
    default: 5,
    min: 1,
    max: 100,
    description:
      "Rows the arguments box shows before a long command is cut; a button then shows all of it.",
    ui: { tab: "Appearance", group: "Approvals", label: "Argument box rows" },
  }),
);
const approvalsShowDiff = sensitive(
  boolSetting({
    id: "approvals.showDiff",
    default: true,
    description:
      'Show the change a file edit would make as a diff; off, "Show all" has to be opened before it is allowed.',
    ui: { tab: "Appearance", group: "Approvals", label: "Show edit diff" },
  }),
);
const approvalsDiffLines = sensitive(
  intSetting({
    id: "approvals.diffLines",
    default: 400,
    min: 1,
    max: 2000,
    description: "Longest diff drawn before the rest is cut; a button then shows all of it.",
    ui: { tab: "Appearance", group: "Approvals", label: "Diff lines" },
  }),
);
const approvalsInlineColumns = intSetting({
  id: "approvals.inlineColumns",
  default: 80,
  min: 20,
  max: 400,
  description:
    "From this width in columns every answer (once, session, always, deny) sits on the card; below it only once and deny do and the rest fold into the menu.",
  ui: { tab: "Appearance", group: "Approvals", label: "All answers inline from width" },
});
const approvalsSmoothScroll = boolSetting({
  id: "approvals.smoothScroll",
  default: true,
  description: "Glide the panel to where its scroll keys point instead of jumping there.",
  ui: { tab: "Appearance", group: "Approvals", label: "Smooth scrolling" },
});
const approvalsWidePatterns = boolSetting({
  id: "approvals.widePatterns",
  default: false,
  description:
    "Offer wide pattern permissions (any arguments, positions) from the command card's menu.",
  ui: { tab: "Appearance", group: "Approvals", label: "Wide pattern permissions" },
});
const approvalsShowKeys = boolSetting({
  id: "approvals.showKeys",
  default: true,
  description: "Show the key of each answer next to its button.",
  ui: { tab: "Appearance", group: "Approvals", label: "Show keys" },
});
const approvalsRedactMask = sensitive(
  text(
    "redactMask",
    "[redacted]",
    "Replaces the value of a secret-looking argument (token, password, key...) in the panel.",
    "Redaction mask",
    false,
  ),
);
const approvalsTitle = text("title", "Permission needed", "Heading.", "Title");
const approvalsCommandTitle = text(
  "commandTitle",
  "Run this command?",
  "Heading of a command's approval in the Minimal interface.",
  "Command title",
);
const approvalsFullCommandTitle = text(
  "fullCommandTitle",
  "Run command",
  "Heading of a command's approval card in the Full interface.",
  "Full command title",
);
const approvalsScopeLabel = consent(
  "scopeLabel",
  "Scope",
  "Label before what a lasting permission would cover.",
  "Scope label",
);
const approvalsOnce = consent(
  "once",
  "Allow once",
  "Button that allows this request only.",
  "Allow once",
);
const approvalsSession = consent(
  "session",
  "Allow for session",
  "Button that allows this exact command again, without asking, until the session ends.",
  "Allow for session",
);
const approvalsAlways = consent(
  "always",
  "Always allow",
  "Button that allows this exact request from now on and keeps it across sessions.",
  "Allow always",
);
const approvalsDeny = consent("deny", "Deny", "Button that refuses the request.", "Deny");
const approvalsQueue = text(
  "queue",
  "{count} more waiting",
  "Shown while several approvals wait; {count} is the number after this one.",
  "Queue label",
);
const approvalsOverflow = text(
  "overflow",
  "\u2026 {count} more lines",
  "Replaces argument lines beyond the limit; {count} is how many were left out.",
  "Overflow label",
);
const approvalsExpand = text(
  "expand",
  "Show all",
  "Button that shows the whole of a long command.",
  "Show all",
);
const approvalsLoading = text(
  "loading",
  "Loading details",
  "Shown in place of the allow button until the card can say what it asks for.",
  "Loading details",
);
const approvalsCollapse = text(
  "collapse",
  "Show less",
  "Button that cuts a long command short again.",
  "Show less",
);
const approvalsSending = text(
  "sending",
  "Sending\u2026",
  "Shown while an answer travels to the runtime.",
  "Sending",
);
const approvalsFailed = text(
  "failed",
  "Not sent",
  "Prefix before the reason when the runtime refuses an answer.",
  "Answer failed",
);
const approvalsAlwaysPositions = consent(
  "alwaysPositions",
  "Always allow these arguments",
  "Button that allows this command with the offered argument positions varying, in this folder, from now on.",
  "Always allow these arguments",
);
const approvalsAlwaysProgram = consent(
  "alwaysProgram",
  "Always allow this program here",
  "Button that allows this program with any arguments in this folder from now on.",
  "Always allow this program here",
);
const approvalsWaiting = text(
  "waiting",
  "Waiting for your approval",
  "Shown on the tool card of a call that waits for an answer in the approval panel.",
  "Waiting label",
);
const approvalsDenyNote = text(
  "denyNote",
  "Deny and say what to do instead",
  "Menu answer that refuses a command and sends the agent your words as the reason.",
  "Deny with a note label",
);
const approvalsDenyNotePlaceholder = text(
  "denyNotePlaceholder",
  "What should it do instead? Enter sends, Esc cancels",
  "Hint in the field that opens for a denial with a note.",
  "Denial note hint",
);
const approvalsDiffCut = text(
  "diffCut",
  "The change is longer than this preview",
  "Note under a change preview the runtime cut short.",
  "Preview cut label",
);
const approvalsMore = consent(
  "moreLabel",
  "More answers",
  "Name of the menu button that holds the other answers (for the session, always, by change).",
  "More answers label",
  false,
);
const approvalsCreatesFolder = text(
  "createsFolder",
  "Creates folder {folders}",
  "Line shown when a file write would first create folders; {folders} lists them.",
  "Creates folder label",
);
const approvalsRemovesMost = consent(
  "removesMost",
  "Removes most of the file: {from} lines become {to}.",
  "Warning when an edit or write leaves less than half of a file; {from} and {to} are the line counts before and after.",
  "Large removal warning",
);
const approvalsCritical = consent(
  "criticalLabel",
  "Always asks, even with Approve all: it {reason}.",
  "Line shown when the runtime treats a command as critical, so no approval mode or saved permission skips the question; {reason} is why.",
  "Critical command label",
  false,
);
const approvalsRunsTool = text(
  "runsTool",
  "This lets the plugin run the tool; anything it changes still asks you separately.",
  "Note on a plugin's request to run one of its tools.",
  "Plugin tool note",
);

export const APPROVALS_SETTINGS = [
  approvalsEnabled,
  approvalsCritical,
  approvalsUnattendedMinutes,
  approvalsShowArguments,
  approvalsMaxArgumentLines,
  approvalsCodeRows,
  approvalsShowDiff,
  approvalsDiffLines,
  approvalsInlineColumns,
  approvalsSmoothScroll,
  approvalsShowKeys,
  approvalsWidePatterns,
  approvalsRedactMask,
  approvalsTitle,
  approvalsCommandTitle,
  approvalsFullCommandTitle,
  approvalsScopeLabel,
  approvalsOnce,
  approvalsSession,
  approvalsAlways,
  approvalsDeny,
  approvalsQueue,
  approvalsOverflow,
  approvalsExpand,
  approvalsLoading,
  approvalsCollapse,
  approvalsSending,
  approvalsFailed,
  approvalsAlwaysPositions,
  approvalsAlwaysProgram,
  approvalsWaiting,
  approvalsDenyNote,
  approvalsDenyNotePlaceholder,
  approvalsDiffCut,
  approvalsCreatesFolder,
  approvalsRemovesMost,
  approvalsRunsTool,
  approvalsMore,
  ...APPROVAL_REVIEW_SETTINGS,
] as const;

export interface ApprovalsConfig extends ApprovalReviewConfig {
  readonly enabled: boolean;
  readonly unattendedMinutes: number;
  readonly showArguments: boolean;
  readonly maxArgumentLines: number;
  readonly codeRows: number;
  readonly showDiff: boolean;
  readonly diffLines: number;
  readonly inlineColumns: number;
  readonly smoothScroll: boolean;
  readonly showKeys: boolean;
  readonly widePatterns: boolean;
  readonly redactMask: string;
  readonly title: string;
  readonly scopeLabel: string;
  readonly once: string;
  readonly session: string;
  readonly always: string;
  readonly deny: string;
  readonly queue: string;
  readonly overflow: string;
  readonly commandTitle: string;
  readonly fullCommandTitle: string;
  readonly expand: string;
  readonly loading: string;
  readonly collapse: string;
  readonly sending: string;
  readonly moreLabel: string;
  readonly denyNote: string;
  readonly denyNotePlaceholder: string;
  readonly failed: string;
  readonly alwaysPositions: string;
  readonly alwaysProgram: string;
  readonly waiting: string;
  readonly diffCut: string;
  readonly createsFolder: string;
  readonly removesMost: string;
  readonly criticalLabel: string;
  readonly runsTool: string;
}

export function approvalsConfig(get: ReadSetting): ApprovalsConfig {
  return {
    ...approvalReviewConfig(get),
    enabled: get(approvalsEnabled),
    unattendedMinutes: get(approvalsUnattendedMinutes),
    showArguments: get(approvalsShowArguments),
    maxArgumentLines: get(approvalsMaxArgumentLines),
    codeRows: get(approvalsCodeRows),
    showDiff: get(approvalsShowDiff),
    diffLines: get(approvalsDiffLines),
    inlineColumns: get(approvalsInlineColumns),
    smoothScroll: get(approvalsSmoothScroll),
    showKeys: get(approvalsShowKeys),
    widePatterns: get(approvalsWidePatterns),
    redactMask: get(approvalsRedactMask),
    title: get(approvalsTitle),
    commandTitle: get(approvalsCommandTitle),
    fullCommandTitle: get(approvalsFullCommandTitle),
    scopeLabel: get(approvalsScopeLabel),
    once: get(approvalsOnce),
    session: get(approvalsSession),
    always: get(approvalsAlways),
    deny: get(approvalsDeny),
    queue: get(approvalsQueue),
    overflow: get(approvalsOverflow),
    expand: get(approvalsExpand),
    loading: get(approvalsLoading),
    collapse: get(approvalsCollapse),
    sending: get(approvalsSending),
    moreLabel: get(approvalsMore),
    denyNote: get(approvalsDenyNote),
    denyNotePlaceholder: get(approvalsDenyNotePlaceholder),
    failed: get(approvalsFailed),
    alwaysPositions: get(approvalsAlwaysPositions),
    alwaysProgram: get(approvalsAlwaysProgram),
    waiting: get(approvalsWaiting),
    diffCut: get(approvalsDiffCut),
    createsFolder: get(approvalsCreatesFolder),
    removesMost: get(approvalsRemovesMost),
    criticalLabel: get(approvalsCritical),
    runsTool: get(approvalsRunsTool),
  };
}
