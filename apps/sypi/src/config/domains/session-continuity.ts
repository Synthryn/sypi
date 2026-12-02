import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Behaviour", group: "Session commands", label });

const idleCompactMinutes = intSetting({
  id: "context.idleCompactMinutes",
  default: 0,
  min: 0,
  max: 10_080,
  description:
    "Minutes without activity after which a conversation already above the auto-compact threshold is compacted. Uses the same threshold as auto-compact, runs only with no run active and no approval waiting, and may cost tokens for the summary. 0 turns it off.",
  ui: ui("Compact when idle (minutes, 0 = off)"),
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
  ui: { tab: "Text", group: "Session commands", label: "Recap text" },
});

export const CONTINUITY_SETTINGS = [
  idleCompactMinutes,
  recapOnResume,
  recapAfterMinutes,
  recapTemplate,
] as const;

export interface ContinuityConfig {
  readonly idleCompactMinutes: number;
  readonly recapOnResume: boolean;
  readonly recapAfterMinutes: number;
  readonly recapTemplate: string;
}

export function continuityConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ContinuityConfig {
  return {
    idleCompactMinutes: get(idleCompactMinutes),
    recapOnResume: get(recapOnResume),
    recapAfterMinutes: get(recapAfterMinutes),
    recapTemplate: get(recapTemplate),
  };
}
