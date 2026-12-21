import { boolSetting, choiceSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Chat", group: "Turn headers", label });
const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `turns.${key}`,
    default: value,
    empty: true,
    description,
    ui: { tab: "Labels", group: "Turn headers", label },
  });

const timestamps = choiceSetting({
  id: "turns.timestamps",
  default: "absolute",
  options: ["off", "relative", "absolute"] as const,
  description:
    "When a message was sent, in its header: the clock time, how long ago (refreshed whenever the screen redraws), or nothing.",
  ui: ui("Timestamps"),
});
export const turnsClock = choiceSetting({
  id: "turns.clock",
  default: "12h",
  options: ["12h", "24h"] as const,
  description:
    "How times of day are written everywhere (messages, status line clock, stats, memory, notifications): 12-hour (2:05 PM) or 24-hour (14:05).",
  ui: ui("Time format"),
});
const model = boolSetting({
  id: "turns.model",
  default: true,
  description: "Show the model that answered in the reply's header.",
  ui: ui("Model chip"),
});
const duration = boolSetting({
  id: "turns.duration",
  default: true,
  description: "Show how long the reply took in its header (counting while it streams).",
  ui: ui("Reply duration"),
});
const tokens = boolSetting({
  id: "turns.tokens",
  default: true,
  description: "Show the tokens the provider reported for the reply, once its receipt is read.",
  ui: ui("Token count"),
});
const separator = text(
  "separator",
  "  \u00b7  ",
  "Separator",
  "Between the parts of a turn header.",
);
const timeGap = text(
  "timeGap",
  "  ",
  "Time gap",
  "Between a turn header's facts and its time of day in Full; Zen and Minimal use the separator.",
);
const checkpointCard = boolSetting({
  id: "turns.checkpointCard",
  default: true,
  description: "Draw a checkpoint card after a reply that changed files, saying they are saved.",
  ui: ui("Checkpoint card"),
});
const checkpointTitle = text(
  "checkpointTitle",
  "Checkpoint",
  "Checkpoint title",
  "The checkpoint card's heading.",
);
const checkpointRule = text(
  "checkpointRule",
  "Checkpoints",
  "Checkpoint rule label",
  "The ruled heading of a checkpoint in the Zen layout.",
);
const checkpointDetail = text(
  "checkpointDetail",
  "turn {turn} \u00b7 {files}",
  "Checkpoint detail",
  "Beside the heading; {turn} is the turn number, {files} the changed files (`1 file`).",
);
const checkpointSaved = text(
  "checkpointSaved",
  "saved",
  "Checkpoint badge",
  "The checkpoint card's badge.",
);
const checkpointNote = text(
  "checkpointNote",
  "Files the agent changed in this turn are saved. /rewind restores them, /undo reverts the turn.",
  "Checkpoint note",
  "The line under the checkpoint card's heading.",
);
const checkpointCliNote = text(
  "checkpointCliNote",
  "\u2014 /rewind restores, /undo reverts",
  "Checkpoint short note",
  "After the badge and detail of a checkpoint in the minimal layout.",
);
const justNow = text("justNow", "just now", "Just now", "Relative time under a minute.");
const minutesAgo = text("minutesAgo", "{n}m ago", "Minutes ago", "Relative time; {n} minutes.");
const hoursAgo = text("hoursAgo", "{n}h ago", "Hours ago", "Relative time; {n} hours.");
const daysAgo = text("daysAgo", "{n}d ago", "Days ago", "Relative time; {n} days.");
const tokensLabel = text("tokensLabel", "{n} tokens", "Token count", "Token count; {n} tokens.");
const replyFootnote = boolSetting({
  id: "transcript.replyFootnote",
  default: false,
  description:
    "A line under each finished reply with the turn's time, its tokens and a marker when the provider read nothing from its cache.",
  ui: ui("Reply footnote"),
});
const replyFootnoteItems = textSetting({
  id: "transcript.replyFootnoteItems",
  default: "time,tokens,cacheMiss",
  empty: true,
  description:
    "What the reply footnote shows, comma-separated and in this order: time, tokens, cost, ttft (time to first word), tps (output tokens per second), cacheMiss. An item the provider reported nothing for is left out.",
  ui: ui("Footnote items"),
});
const cacheMissLabel = text(
  "cacheMissLabel",
  "cache miss",
  "Cache miss",
  "Reply footnote marker for a reply whose input the provider did not read from its cache.",
);

export const TURNS_SETTINGS = [
  timestamps,
  turnsClock,
  model,
  duration,
  tokens,
  separator,
  timeGap,
  checkpointCard,
  checkpointTitle,
  checkpointRule,
  checkpointDetail,
  checkpointSaved,
  checkpointNote,
  checkpointCliNote,
  justNow,
  minutesAgo,
  hoursAgo,
  daysAgo,
  tokensLabel,
  replyFootnote,
  replyFootnoteItems,
  cacheMissLabel,
] as const;

export interface TurnsConfig {
  readonly timestamps: "off" | "relative" | "absolute";
  readonly clock: "24h" | "12h";
  readonly model: boolean;
  readonly duration: boolean;
  readonly tokens: boolean;
  readonly separator: string;
  readonly timeGap: string;
  readonly checkpointCard: boolean;
  readonly checkpointTitle: string;
  readonly checkpointRule: string;
  readonly checkpointDetail: string;
  readonly checkpointSaved: string;
  readonly checkpointNote: string;
  readonly checkpointCliNote: string;
  readonly justNow: string;
  readonly minutesAgo: string;
  readonly hoursAgo: string;
  readonly daysAgo: string;
  readonly tokensLabel: string;
  readonly replyFootnote: boolean;
  readonly replyFootnoteItems: string;
  readonly cacheMissLabel: string;
}

export function turnsConfig(get: <T>(definition: SettingDefinition<T>) => T): TurnsConfig {
  return {
    timestamps: get(timestamps),
    clock: get(turnsClock),
    model: get(model),
    duration: get(duration),
    tokens: get(tokens),
    separator: get(separator),
    timeGap: get(timeGap),
    checkpointCard: get(checkpointCard),
    checkpointTitle: get(checkpointTitle),
    checkpointRule: get(checkpointRule),
    checkpointDetail: get(checkpointDetail),
    checkpointSaved: get(checkpointSaved),
    checkpointNote: get(checkpointNote),
    checkpointCliNote: get(checkpointCliNote),
    justNow: get(justNow),
    minutesAgo: get(minutesAgo),
    hoursAgo: get(hoursAgo),
    daysAgo: get(daysAgo),
    tokensLabel: get(tokensLabel),
    replyFootnote: get(replyFootnote),
    replyFootnoteItems: get(replyFootnoteItems),
    cacheMissLabel: get(cacheMissLabel),
  };
}
