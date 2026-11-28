import { boolSetting, choiceSetting, intSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Progress", label });

const reduceMotion = boolSetting({
  id: "progress.reduceMotion",
  default: false,
  description:
    "Hold every progress animation still: the spinner shows one frame and the live reply neither pulses nor shimmers.",
  ui: ui("Reduce motion"),
});
const livePulse = choiceSetting({
  id: "progress.livePulse",
  default: "shimmer",
  options: ["off", "pulse", "shimmer"] as const,
  description:
    "How the reply that is still streaming shows life: a light sweeping over its name, its bubble breathing, or nothing.",
  ui: ui("Live reply"),
});
const pulseMs = intSetting({
  id: "progress.pulseMs",
  default: 400,
  min: 100,
  max: 4000,
  description: "Milliseconds between steps of the live reply's pulse or shimmer.",
  ui: ui("Live reply step"),
});
const smoothElapsed = boolSetting({
  id: "progress.smoothElapsed",
  default: true,
  description:
    "Keep a running tool's elapsed time counting between the runtime's reports instead of jumping.",
  ui: ui("Smooth elapsed time"),
});
const tickMs = intSetting({
  id: "progress.tickMs",
  default: 100,
  min: 50,
  max: 2000,
  description: "Milliseconds between redraws of a running counter. Nothing ticks while idle.",
  ui: ui("Counter interval"),
});

export const PROGRESS_SETTINGS = [reduceMotion, livePulse, pulseMs, smoothElapsed, tickMs] as const;

export interface ProgressConfig {
  readonly reduceMotion: boolean;
  readonly livePulse: "off" | "pulse" | "shimmer";
  readonly pulseMs: number;
  readonly smoothElapsed: boolean;
  readonly tickMs: number;
}

export function progressConfig(get: <T>(definition: SettingDefinition<T>) => T): ProgressConfig {
  return {
    reduceMotion: get(reduceMotion),
    livePulse: get(livePulse),
    pulseMs: get(pulseMs),
    smoothElapsed: get(smoothElapsed),
    tickMs: get(tickMs),
  };
}
