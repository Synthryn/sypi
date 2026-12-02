import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import {
  CONTINUITY_SETTINGS,
  continuityConfig,
  type ContinuityConfig,
} from "./session-continuity.ts";

const text = (key: string, value: string, description: string, label: string, empty = true) =>
  textSetting({
    id: `session.${key}`,
    default: value,
    empty,
    description,
    ui: { tab: "Text", group: "Session commands", label },
  });

const CD_CONFIRM = ["always", "dirty", "never"] as const;

const sessionContextShow = boolSetting({
  id: "session.contextShow",
  default: true,
  description: "Show how much of the model's context window the conversation uses.",
  ui: { tab: "Appearance", group: "Session commands", label: "Show context usage" },
});
const sessionContextLabel = text(
  "contextLabel",
  "ctx {percent}%",
  "Status line text for a provider-reported context usage; {percent} is the share of the window in use.",
  "Context usage label",
  false,
);
const sessionContextEstimatedLabel = text(
  "contextEstimatedLabel",
  "ctx ~{percent}%",
  "Status line text when the runtime estimated the context usage; {percent} is the share in use.",
  "Estimated context usage label",
);
const sessionContextUnavailableLabel = text(
  "contextUnavailableLabel",
  "",
  "Status line text when the model's window or the request's size is unknown (for example \"ctx ?\"); empty hides it.",
  "Unavailable context usage label",
);
const sessionAutoCompact = boolSetting({
  id: "session.autoCompact",
  default: false,
  description:
    "Compact the conversation before the next message once its context use reaches the threshold. Off asks nothing and compacts only with /compact.",
  ui: { tab: "Behaviour", group: "Session commands", label: "Auto-compact" },
});
const sessionCompactThreshold = intSetting({
  id: "session.compactThreshold",
  default: 80,
  min: 10,
  max: 100,
  description: "Percent of the context window at which auto-compaction is staged.",
  ui: { tab: "Behaviour", group: "Session commands", label: "Auto-compact at (%)" },
});
const sessionCompactThresholdTokens = intSetting({
  id: "session.compactThresholdTokens",
  default: 0,
  min: 0,
  max: 10_000_000,
  description:
    "Tokens of context at which auto-compaction is staged, instead of the percentage above; 0 uses the percentage. Like the percentage it applies once the model's window is known.",
  ui: { tab: "Behaviour", group: "Session commands", label: "Auto-compact at tokens (0 = use %)" },
});
const sessionCompactMarker = text(
  "compactMarker",
  "Context compacted \u00b7 {count} earlier records summarized",
  "First line of the transcript block shown when a compaction finishes; {count} is how many records it replaced.",
  "Compaction marker",
  false,
);
const sessionCompactShowSummary = boolSetting({
  id: "session.compactShowSummary",
  default: true,
  description: "Show the summary the compaction installed under its marker in the transcript.",
  ui: { tab: "Appearance", group: "Session commands", label: "Show compaction summary" },
});
const sessionCompactMaxSummaryLines = intSetting({
  id: "session.compactMaxSummaryLines",
  default: 12,
  min: 1,
  max: 400,
  description: "Longest summary drawn under the marker, in lines; the rest is cut.",
  ui: { tab: "Appearance", group: "Session commands", label: "Summary lines" },
});
const sessionCompactQueued = text(
  "compactQueued",
  "Compaction queued \u2014 it runs before your next message.",
  "Shown after /compact is accepted and until the runtime starts it.",
  "Compaction queued",
);
const sessionCompactAutoQueued = text(
  "compactAutoQueued",
  "Context at {percent}% \u2014 compacting before your next message.",
  "Shown when auto-compaction staged a compaction; {percent} is the context use.",
  "Auto-compaction queued",
);
const sessionCompactRunning = text(
  "compactRunning",
  "Compacting the conversation\u2026",
  "Shown while the runtime prepares the summary.",
  "Compaction running",
);
const sessionCompactAwaiting = text(
  "compactAwaiting",
  "Compaction needs your consent",
  "Heading of the consent prompt when the runtime's own policy asks before compacting.",
  "Compaction consent",
);
const sessionCompactAllow = text(
  "compactAllow",
  "Compact",
  "Button that lets the runtime compact now.",
  "Compact button",
);
const sessionCompactDecline = text(
  "compactDecline",
  "Not now",
  "Button that declines a compaction the runtime proposed.",
  "Decline button",
);
const sessionCompactFailed = text(
  "compactFailed",
  "Compaction did not finish",
  "Prefix before the reason when a compaction fails or is blocked.",
  "Compaction failed",
);
const sessionCompactCancel = text(
  "compactCancel",
  "Cancel",
  "Button that withdraws a queued compaction.",
  "Cancel queued",
);

const sessionCdConfirm = sensitive(
  choiceSetting({
    id: "session.cdConfirm",
    default: "dirty",
    options: CD_CONFIRM,
    description:
      "When /cd asks before moving: always, only when the session has messages or a draft, or never.",
    ui: { tab: "Behaviour", group: "Session commands", label: "Confirm /cd" },
  }),
);
const sessionCdTitle = text(
  "cdTitle",
  "Move this session?",
  "Heading of the confirmation shown before /cd.",
  "Move heading",
);
const sessionCdWarning = text(
  "cdWarning",
  "The conversation stays with {from}; {to} opens its own session. Tools run in {to} from then on.",
  "Explains what moving does; {from} is the current and {to} the new directory.",
  "Move warning",
  false,
);
const sessionCdConfirmLabel = text(
  "cdConfirmLabel",
  "Move",
  "Button that confirms the move.",
  "Move button",
);
const sessionCdCancelLabel = text(
  "cdCancelLabel",
  "Stay",
  "Button that cancels the move.",
  "Stay button",
);
const sessionCdMoving = text(
  "cdMoving",
  "Moving to {to}\u2026",
  "Shown while the runtime restarts in the new directory; {to} is the directory.",
  "Moving",
);
const sessionCdFailed = text(
  "cdFailed",
  "Not moved",
  "Prefix before the reason when /cd fails.",
  "Move failed",
);

const sessionSideTitle = text(
  "sideTitle",
  "Side question",
  "Heading of the side panel.",
  "Side heading",
);
const sessionSideNote = text(
  "sideNote",
  "Not part of the conversation",
  "Reminder under the heading that the answer is not kept in the conversation.",
  "Side note",
);
const sessionSideAsking = text(
  "sideAsking",
  "Asking\u2026",
  "Shown while the answer is awaited.",
  "Side asking",
);
const sessionSideStop = text("sideStop", "Stop", "Button that cancels the question.", "Stop");
const sessionSideDismiss = text(
  "sideDismiss",
  "Dismiss",
  "Button that closes the side panel.",
  "Dismiss",
);
const sessionSideFailed = text(
  "sideFailed",
  "No answer",
  "Prefix before the reason when a side question fails.",
  "Side failed",
);
const sessionSideCancelled = text(
  "sideCancelled",
  "Stopped",
  "Shown when the question was stopped.",
  "Side stopped",
);
const sessionSideMaxLines = intSetting({
  id: "session.sideMaxLines",
  default: 14,
  min: 3,
  max: 200,
  description: "Longest answer drawn in the side panel, in lines; the rest is cut.",
  ui: { tab: "Appearance", group: "Session commands", label: "Side answer lines" },
});

const sessionSideReceipt = text(
  "sideReceipt",
  "{input} in \u00b7 {output} out{cost}",
  "Line under a side answer with what the question cost; {input}, {output}, {total} and {cost} are filled in. Empty hides it.",
  "Side usage receipt",
);
const sessionSideReceiptCost = text(
  "sideReceiptCost",
  " \u00b7 ${amount}",
  "Fills {cost} in the receipt when the provider reported a price; {amount} is in US dollars. Nothing is shown otherwise.",
  "Side receipt price",
);
const sessionSideReceiptUnknown = text(
  "sideReceiptUnknown",
  "?",
  "Shown in place of a token count the provider did not report.",
  "Side receipt unknown",
  false,
);

export const SESSION_SETTINGS = [
  sessionContextShow,
  sessionContextLabel,
  sessionContextEstimatedLabel,
  sessionContextUnavailableLabel,
  sessionAutoCompact,
  sessionCompactThreshold,
  sessionCompactThresholdTokens,
  sessionCompactMarker,
  sessionCompactShowSummary,
  sessionCompactMaxSummaryLines,
  sessionCompactQueued,
  sessionCompactAutoQueued,
  sessionCompactRunning,
  sessionCompactAwaiting,
  sessionCompactAllow,
  sessionCompactDecline,
  sessionCompactFailed,
  sessionCompactCancel,
  sessionCdConfirm,
  sessionCdTitle,
  sessionCdWarning,
  sessionCdConfirmLabel,
  sessionCdCancelLabel,
  sessionCdMoving,
  sessionCdFailed,
  sessionSideTitle,
  sessionSideNote,
  sessionSideAsking,
  sessionSideStop,
  sessionSideDismiss,
  sessionSideFailed,
  sessionSideCancelled,
  sessionSideMaxLines,
  sessionSideReceipt,
  sessionSideReceiptCost,
  sessionSideReceiptUnknown,
  ...CONTINUITY_SETTINGS,
] as const;

export interface SessionConfig {
  readonly contextShow: boolean;
  readonly contextLabel: string;
  readonly contextEstimatedLabel: string;
  readonly contextUnavailableLabel: string;
  readonly autoCompact: boolean;
  readonly compactThreshold: number;
  readonly compactThresholdTokens: number;
  readonly continuity: ContinuityConfig;
  readonly compactMarker: string;
  readonly compactShowSummary: boolean;
  readonly compactMaxSummaryLines: number;
  readonly compact: {
    readonly queued: string;
    readonly autoQueued: string;
    readonly running: string;
    readonly awaiting: string;
    readonly allow: string;
    readonly decline: string;
    readonly failed: string;
    readonly cancel: string;
  };
  readonly cd: {
    readonly confirm: (typeof CD_CONFIRM)[number];
    readonly title: string;
    readonly warning: string;
    readonly confirmLabel: string;
    readonly cancelLabel: string;
    readonly moving: string;
    readonly failed: string;
  };
  readonly side: {
    readonly title: string;
    readonly note: string;
    readonly asking: string;
    readonly stop: string;
    readonly dismiss: string;
    readonly failed: string;
    readonly cancelled: string;
    readonly maxLines: number;
    readonly receipt: string;
    readonly receiptCost: string;
    readonly receiptUnknown: string;
  };
}

export function sessionConfig(get: <T>(definition: SettingDefinition<T>) => T): SessionConfig {
  return {
    contextShow: get(sessionContextShow),
    contextLabel: get(sessionContextLabel),
    contextEstimatedLabel: get(sessionContextEstimatedLabel),
    contextUnavailableLabel: get(sessionContextUnavailableLabel),
    autoCompact: get(sessionAutoCompact),
    compactThreshold: get(sessionCompactThreshold),
    compactThresholdTokens: get(sessionCompactThresholdTokens),
    continuity: continuityConfig(get),
    compactMarker: get(sessionCompactMarker),
    compactShowSummary: get(sessionCompactShowSummary),
    compactMaxSummaryLines: get(sessionCompactMaxSummaryLines),
    compact: {
      queued: get(sessionCompactQueued),
      autoQueued: get(sessionCompactAutoQueued),
      running: get(sessionCompactRunning),
      awaiting: get(sessionCompactAwaiting),
      allow: get(sessionCompactAllow),
      decline: get(sessionCompactDecline),
      failed: get(sessionCompactFailed),
      cancel: get(sessionCompactCancel),
    },
    cd: {
      confirm: get(sessionCdConfirm),
      title: get(sessionCdTitle),
      warning: get(sessionCdWarning),
      confirmLabel: get(sessionCdConfirmLabel),
      cancelLabel: get(sessionCdCancelLabel),
      moving: get(sessionCdMoving),
      failed: get(sessionCdFailed),
    },
    side: {
      title: get(sessionSideTitle),
      note: get(sessionSideNote),
      asking: get(sessionSideAsking),
      stop: get(sessionSideStop),
      dismiss: get(sessionSideDismiss),
      failed: get(sessionSideFailed),
      cancelled: get(sessionSideCancelled),
      maxLines: get(sessionSideMaxLines),
      receipt: get(sessionSideReceipt),
      receiptCost: get(sessionSideReceiptCost),
      receiptUnknown: get(sessionSideReceiptUnknown),
    },
  };
}
