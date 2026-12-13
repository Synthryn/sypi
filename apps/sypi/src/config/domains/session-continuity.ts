import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const ui = (label: string) => ({ tab: "Behaviour", group: "Session commands", label });

const idleCompactMinutes = intSetting({
  id: "context.idleCompactMinutes",
  default: 0,
  min: 0,
  max: 10_080,
  description:
    "Minutes without activity after which a conversation the runtime reports at or above its compaction threshold (or at `context.idleCompactTokens`, when set) is compacted. Runs only with no run active and no approval waiting, and may cost tokens for the summary. 0 turns it off.",
  ui: ui("Compact when idle (minutes, 0 = off)"),
});
const idleCompactTokens = intSetting({
  id: "context.idleCompactTokens",
  default: 0,
  min: 0,
  max: 10_000_000,
  description:
    "Tokens of context at which an idle conversation is compacted. 0 compacts once the runtime reports the context at or above the profile's own compaction threshold. Needs context.idleCompactMinutes above 0.",
  ui: ui("Compact when idle at tokens (0 = profile threshold)"),
});
const idleCompactMethod = choiceSetting({
  id: "context.idleCompactMethod",
  default: "summary",
  options: ["summary", "shake"] as const,
  description:
    "How an idle conversation is compacted. summary: the profile's usual compaction, which asks the model for a summary. shake: trim old tool results locally with no model call (the originals stay readable). Needs context.idleCompactMinutes above 0.",
  ui: ui("Idle compaction method"),
});
const recapOnResume = boolSetting({
  id: "session.recapOnResume",
  default: false,
  description:
    "When you return to a session after the time below, add a short note to the transcript with how long you were away and the last request and reply. Built from the saved conversation; no model call, no tokens.",
  ui: ui("Recap on resume"),
});
const recapAfterMinutes = intSetting({
  id: "session.recapAfterMinutes",
  default: 30,
  min: 1,
  max: 10_080,
  description: "Minutes away after which returning to a session shows the recap.",
  ui: ui("Recap after (minutes)"),
});
const recapTemplate = textSetting({
  id: "session.recapTemplate",
  default: "Welcome back \u2014 away {away}.\nYou last asked: {request}\nLast reply: {reply}",
  empty: false,
  description:
    "Text of the recap; {away}, {request} and {reply} are filled in. A line whose value is unknown is dropped.",
  ui: { tab: "Labels", group: "Session commands", label: "Recap text" },
});

export const CONTINUITY_SETTINGS = [
  idleCompactMinutes,
  idleCompactTokens,
  idleCompactMethod,
  recapOnResume,
  recapAfterMinutes,
  recapTemplate,
] as const;

export interface ContinuityConfig {
  readonly idleCompactMinutes: number;
  readonly idleCompactTokens: number;
  readonly idleCompactMethod: "summary" | "shake";
  readonly recapOnResume: boolean;
  readonly recapAfterMinutes: number;
  readonly recapTemplate: string;
}

export function continuityConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ContinuityConfig {
  return {
    idleCompactMinutes: get(idleCompactMinutes),
    idleCompactTokens: get(idleCompactTokens),
    idleCompactMethod: get(idleCompactMethod),
    recapOnResume: get(recapOnResume),
    recapAfterMinutes: get(recapAfterMinutes),
    recapTemplate: get(recapTemplate),
  };
}
