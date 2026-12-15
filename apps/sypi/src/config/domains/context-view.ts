import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Context" } as const;

const contextConfirmClear = boolSetting({
  id: "contextView.confirmClear",
  default: true,
  description:
    "Ask before /clear empties the context of a session that has messages. Off, /clear runs at once.",
  ui: { ...UI, label: "Confirm /clear" },
});
const contextConfirmDrop = boolSetting({
  id: "contextView.confirmDrop",
  default: true,
  description:
    "Ask before a turn is dropped from future context in the context viewer. Off, Drop acts at once.",
  ui: { ...UI, label: "Confirm dropping a turn" },
});

const contextPruneKeepLast = intSetting({
  id: "contextView.pruneKeepLast",
  default: 20,
  min: 0,
  max: 10000,
  description:
    "Tool results kept whole when the context viewer previews leaving old tool results out of requests.",
  ui: { ...UI, label: "Tool results kept when pruning" },
});

const CONTEXT_TEXT = textTable("contextView", UI, {
  title: ["Context", "Viewer title", "Heading of the /context viewer."],
  close: ["Close", "Close button", "Label of the button that closes the viewer."],
  summary: [
    "Blocks: {blocks}, about {tokens} tokens",
    "Summary line",
    "Totals over the blocks that still count; {blocks} and {tokens} are numbers.",
  ],
  estimate: [
    "Sizes are estimates (about 4 characters per token); the provider counts exactly.",
    "Estimate note",
    "Explains that the sizes shown are not the provider's count.",
  ],
  systemLabel: [
    "System and instructions",
    "System block label",
    "Names the block of instructions the runtime sends first. It cannot be dropped.",
  ],
  kindUser: ["You", "User block label", "Names a message you wrote."],
  kindAssistant: ["Assistant", "Assistant block label", "Names a reply."],
  kindToolResult: ["Tool result", "Tool result block label", "Names the output of a tool."],
  kindAttachments: [
    "Attachments",
    "Attachments block label",
    "Names files or images sent with a message.",
  ],
  kindSummary: [
    "Summary",
    "Summary block label",
    "Names the short summary that stands in for earlier turns after they were compacted.",
  ],
  tokens: ["{tokens} tok", "Size text", "Size of one block; {tokens} is the estimate."],
  droppedMark: ["dropped", "Dropped mark", "Marks a block that is no longer sent."],
  dropLabel: ["Drop", "Drop button", "Drops the turn a block belongs to from future context."],
  dropQuestion: [
    "Drop this turn from future context? It stays saved on disk and in the transcript.",
    "Drop question",
    "Asked before a turn is dropped.",
  ],
  dropConfirmLabel: ["Drop", "Drop confirm button", "Confirms dropping the turn."],
  dropKeepLabel: ["Keep", "Drop cancel button", "Keeps the turn in the context."],
  dropDone: [
    "Dropped. It will not be sent again; the saved messages stay on disk.",
    "Dropped notice",
    "Shown after a turn was dropped.",
  ],
  dropFailed: [
    "Could not drop: {reason}",
    "Drop failure",
    "Shown when a drop was refused; {reason} is why.",
  ],
  runningNote: [
    "A run is active: stop it before dropping anything.",
    "Run active note",
    "Shown while a run is active and the drop buttons are off.",
  ],
  empty: ["Nothing in the context yet.", "Empty text", "Shown when no block is in the context."],
  loading: [
    "Reading the context\u2026",
    "Loading text",
    "Shown while the runtime reads the blocks.",
  ],
  unavailable: [
    "This runtime cannot show its context.",
    "Unavailable text",
    "Shown when the runtime offers no context blocks.",
  ],
  pruneTitle: [
    "Old tool results",
    "Prune heading",
    "Heading of the part of the context viewer that leaves old tool results out of requests.",
  ],
  pruneHint: [
    "To do this before every request, turn on autoPrune and autoPruneKeepLast in the profile's context settings.",
    "Prune hint",
    "Points to the profile settings that prune automatically.",
  ],
  prunePlanLabel: [
    "Preview keep last {count}",
    "Prune preview button",
    "Previews dropping all but the newest tool results; {count} is how many stay.",
  ],
  pruneSelectedLabel: [
    "Preview selected ({count})",
    "Prune selected button",
    "Previews dropping the tool results ticked in the last report; {count} is how many are ticked.",
  ],
  pruneApplyLabel: ["Apply", "Prune apply button", "Applies the previewed prune."],
  pruneRestoreLabel: [
    "Restore all",
    "Prune restore button",
    "Sends every left-out tool result again.",
  ],
  pruneSelectLabel: [
    "Select {operation}",
    "Prune select button",
    "Ticks a tool result for Preview selected; {operation} names it.",
  ],
  pruneSelectedMark: [
    "Selected {operation}",
    "Prune selected mark",
    "Shown on a ticked tool result; {operation} names it.",
  ],
  pruneWould: [
    "Would drop {dropped}, skip {skipped}. {before} to {after} bytes, about {tokens} tokens saved.",
    "Prune preview report",
    "Result of a preview; nothing changed yet.",
  ],
  pruneDone: [
    "Dropped {dropped}, skipped {skipped}. {before} to {after} bytes, about {tokens} tokens saved.",
    "Prune applied report",
    "Result of an applied prune.",
  ],
  pruneRow: [
    "{operation} {id}, {bytes} bytes, {age} turns back",
    "Prune row",
    "One tool result in a report.",
  ],
  pruneSkippedRow: ["Skipped {id}: {reason}", "Prune skipped row", "One tool result left alone."],
  pruneReasonUnknown: [
    "not a result of the last request",
    "Skip reason: unknown",
    "Why an id that no request carried was skipped.",
  ],
  pruneReasonDropped: [
    "already left out",
    "Skip reason: dropped",
    "Why an already dropped result was skipped.",
  ],
  pruneReasonSmall: [
    "too small to save anything",
    "Skip reason: small",
    "Why a result smaller than its stand-in was skipped.",
  ],
  pruneReasonOriginal: [
    "its original is no longer stored",
    "Skip reason: original",
    "Why a result whose stored original is unreadable was skipped.",
  ],
  pruneNothing: [
    "Nothing to choose from yet: the session has made no request.",
    "Prune not observed note",
    "Shown when no request has carried tool results yet.",
  ],
  pruneRestored: [
    "Restored {count}.",
    "Prune restored notice",
    "Shown after results were restored.",
  ],
  pruneFailed: [
    "Could not prune: {reason}",
    "Prune failure",
    "Shown when the runtime refused; {reason} is why.",
  ],
  clearTitle: [
    "Clear the context?",
    "Clear heading",
    "Heading of the confirmation shown before /clear.",
  ],
  clearWarning: [
    "The next message starts with an empty context. The title, settings and files stay, and the saved messages stay on disk.",
    "Clear warning",
    "Explains what /clear does.",
  ],
  clearConfirmLabel: ["Clear", "Clear confirm button", "Confirms clearing the context."],
  clearCancelLabel: ["Keep", "Clear cancel button", "Keeps the context."],
  clearing: [
    "Clearing the context\u2026",
    "Clearing text",
    "Shown while the context is being cleared.",
  ],
  clearDone: [
    "Context cleared. Earlier messages are no longer sent; they stay saved on disk.",
    "Cleared notice",
    "Shown in the transcript after /clear.",
  ],
  clearFailed: [
    "Could not clear the context",
    "Clear failure",
    "Prefix before the reason when /clear fails.",
  ],
});

export const CONTEXT_VIEW_SETTINGS = [
  contextConfirmClear,
  contextConfirmDrop,
  contextPruneKeepLast,
  ...Object.values(CONTEXT_TEXT),
] as const;

export type ContextViewConfig = TextValues<typeof CONTEXT_TEXT> & {
  readonly confirmClear: boolean;
  readonly confirmDrop: boolean;
  readonly pruneKeepLast: number;
};

export function contextViewConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ContextViewConfig {
  return {
    ...textValues(CONTEXT_TEXT, get),
    confirmClear: get(contextConfirmClear),
    confirmDrop: get(contextConfirmDrop),
    pruneKeepLast: get(contextPruneKeepLast),
  };
}
