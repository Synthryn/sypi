import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type ReadSetting,
  type SettingDefinition,
} from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Progress", label });

const reduceMotion = boolSetting({
  id: "progress.reduceMotion",
  default: false,
  description:
    "Hold every progress animation still: the spinner shows one frame and the live reply neither pulses nor shimmers. Unset, it follows the system's reduced-motion setting.",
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
const waitingTickMs = intSetting({
  id: "progress.waitingTickMs",
  default: 1000,
  min: 50,
  max: 10_000,
  description:
    "Milliseconds between redraws of a counter and spinner while the tool waits for your approval, so a remote screen goes quiet.",
  ui: ui("Counter interval while waiting"),
});

const typingMark = boolSetting({
  id: "progress.typingMark",
  default: true,
  description:
    "While a reply streams, its small mark breathes with the live reply's step. Follows Live reply: off holds it still.",
  ui: ui("Typing mark"),
});
const messageFade = boolSetting({
  id: "progress.messageFade",
  default: true,
  description:
    "A message that arrives while you watch fades in. Only on terminals that draw text as cells: pixel text cannot be dimmed, so it appears at once there.",
  ui: ui("Fade in new messages"),
});
const cardMotion = boolSetting({
  id: "progress.cardMotion",
  default: true,
  description: "A tool card opens and closes with a short height animation and a turning marker.",
  ui: ui("Animate tool cards"),
});
const chevronMid = textSetting({
  id: "progress.chevronMidGlyph",
  default: "\u25e2",
  empty: true,
  description: "The marker a tool card shows between its closed and open markers while it moves.",
  ui: ui("Card turning marker"),
});
const smoothJump = boolSetting({
  id: "progress.smoothJump",
  default: true,
  description: "Jump to live glides to the end of the conversation instead of cutting there.",
  ui: ui("Smooth jump to live"),
});

const smoothStreaming = boolSetting({
  id: "transcript.smoothStreaming",
  default: false,
  description:
    "Reveal a streaming reply at an even pace instead of in the bursts it arrives in. Only the view is paced; the text is complete as received. Skipped under Reduce motion or a motion length of 0.",
  ui: ui("Smooth streaming"),
});

export const PROGRESS_SETTINGS = [
  reduceMotion,
  livePulse,
  pulseMs,
  smoothElapsed,
  tickMs,
  waitingTickMs,
  typingMark,
  messageFade,
  cardMotion,
  chevronMid,
  smoothJump,
  smoothStreaming,
] as const;

export interface ProgressConfig {
  readonly reduceMotion: boolean;
  /** What the person set; absent while SyPi follows the system's setting. */
  readonly motionChoice?: boolean;
  readonly livePulse: "off" | "pulse" | "shimmer";
  readonly pulseMs: number;
  readonly smoothElapsed: boolean;
  readonly tickMs: number;
  readonly waitingTickMs: number;
  readonly typingMark: boolean;
  readonly messageFade: boolean;
  readonly cardMotion: boolean;
  readonly chevronMidGlyph: string;
  readonly smoothJump: boolean;
  readonly smoothStreaming: boolean;
}

/**
 * Records whether reduced motion was set by the person, whose word then wins over the system's.
 * Linear mode is read, not watched: it holds every animation still, whatever either says.
 */
export function withMotionChoice<
  C extends {
    readonly progress: ProgressConfig;
    readonly appearance: { readonly linear: boolean };
  },
>(
  settings: {
    get<T>(definition: SettingDefinition<T>): T;
    effective(definition: typeof reduceMotion): { readonly source: { readonly layer: string } };
  },
  build: (get: ReadSetting) => C,
): C {
  const config = build((definition) => settings.get(definition));
  if (config.appearance.linear)
    return {
      ...config,
      progress: { ...config.progress, reduceMotion: true, motionChoice: true },
    };
  if (settings.effective(reduceMotion).source.layer === "default") return config;
  const { progress } = config;
  return { ...config, progress: { ...progress, motionChoice: progress.reduceMotion } };
}

/** The system's answer, taken only while the person set nothing. */
export function withSystemMotion<C extends { readonly progress: ProgressConfig }>(
  config: C,
  reduced: boolean,
): C {
  const { progress } = config;
  if (progress.motionChoice !== undefined || progress.reduceMotion === reduced) return config;
  return { ...config, progress: { ...progress, reduceMotion: reduced } };
}

export function progressConfig(get: ReadSetting): ProgressConfig {
  return {
    reduceMotion: get(reduceMotion),
    livePulse: get(livePulse),
    pulseMs: get(pulseMs),
    smoothElapsed: get(smoothElapsed),
    tickMs: get(tickMs),
    waitingTickMs: get(waitingTickMs),
    typingMark: get(typingMark),
    messageFade: get(messageFade),
    cardMotion: get(cardMotion),
    chevronMidGlyph: get(chevronMid),
    smoothJump: get(smoothJump),
    smoothStreaming: get(smoothStreaming),
  };
}
