import { boolSetting, choiceSetting, intSetting, type ReadSetting } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (label: string) => ({ tab: "Interface", group: "Toasts", label });

const TOAST_PLACEMENTS = [
  "top end",
  "top start",
  "top center",
  "bottom end",
  "bottom start",
  "bottom center",
] as const;

const toastsEnabled = boolSetting({
  id: "toasts.enabled",
  default: true,
  description: "Show short notifications (copied, saved, a job finished) over the conversation.",
  ui: ui("Show toasts"),
});
const toastsPlacement = choiceSetting({
  id: "toasts.placement",
  default: "top end",
  options: TOAST_PLACEMENTS,
  description: "The corner or edge the stack of toasts sits in.",
  ui: ui("Position"),
});
const toastsMax = intSetting({
  id: "toasts.max",
  default: 4,
  min: 1,
  max: 10,
  description: "Most toasts on screen at once; a new one pushes the oldest out.",
  ui: ui("Most at once"),
});
const toastsMaxNarrow = intSetting({
  id: "toasts.maxNarrow",
  default: 2,
  min: 1,
  max: 10,
  description:
    "Most toasts on screen at once in a narrow window, so they leave the sheet beneath readable.",
  ui: ui("Most at once (narrow)"),
});
const toastsDuration = intSetting({
  id: "toasts.durationMs",
  default: 4000,
  min: 0,
  max: 120000,
  description:
    "Milliseconds a toast stays before it goes away; 0 keeps it until it is dismissed. Hovering holds it.",
  ui: ui("Show for (ms)"),
});
const toastsStickyErrors = boolSetting({
  id: "toasts.stickyErrors",
  default: true,
  description: "A toast that reports a failure stays until it is dismissed or clicked.",
  ui: ui("Keep failures"),
});
const toastsWidth = intSetting({
  id: "toasts.width",
  default: 44,
  min: 20,
  max: 120,
  description: "Width of a toast in columns (never wider than the window).",
  ui: ui("Width"),
});
const toastsSlide = boolSetting({
  id: "toasts.slide",
  default: true,
  description:
    "A toast slides in from the edge it is stacked against. Reduce motion makes it instant.",
  ui: ui("Slide in"),
});
const toastsCountdown = boolSetting({
  id: "toasts.countdown",
  default: false,
  description: "A thin bar along the bottom of a toast shrinks as its time runs out.",
  ui: ui("Countdown bar"),
});
const TEXT = textTable(
  "toasts",
  { group: "Toast text" },
  {
    copied: [
      "Copied to the clipboard",
      "Copied toast",
      "Shown after text was copied. Empty shows no toast for copying, except when it failed.",
    ],
    copiedTmux: [
      "Copied to the tmux buffer",
      "Copied in tmux toast",
      "Shown after text was copied inside tmux, which keeps it in its paste buffer and passes it on to the terminal.",
    ],
    copySent: [
      "Sent to the terminal's clipboard",
      "Copy sent toast",
      "Shown after text was sent to a terminal that does not say whether it took it.",
    ],
    copyFailed: [
      "Could not copy: {reason}",
      "Copy failed toast",
      "Shown when text could not be copied; {reason} says why. Empty shows nothing.",
    ],
    jobFinished: [
      "Job finished: {label}",
      "Job finished toast",
      "Shown when a background job ends well; {label} is its command. Clicking it opens the job. Empty shows nothing.",
    ],
    jobFailed: [
      "Job failed: {label}",
      "Job failed toast",
      "Shown when a background job fails; {label} is its command. Clicking it opens the job. Empty shows nothing.",
    ],
    pluginFailed: [
      "{message}",
      "Plugin notice toast",
      "Shown when a package's command fails; {message} is the sentence the transcript notice carries. Empty shows nothing.",
    ],
    dismiss: ["Dismiss", "Dismiss button", "Accessible name of the button that closes a toast."],
    closeGlyph: ["\u2715", "Dismiss glyph", "What the button that closes a toast shows."],
  },
);

export const TOASTS_SETTINGS = [
  toastsEnabled,
  toastsPlacement,
  toastsMax,
  toastsMaxNarrow,
  toastsDuration,
  toastsStickyErrors,
  toastsWidth,
  toastsSlide,
  toastsCountdown,
  ...Object.values(TEXT),
];

export type ToastsConfig = TextValues<typeof TEXT> & {
  readonly enabled: boolean;
  readonly placement: (typeof TOAST_PLACEMENTS)[number];
  readonly max: number;
  readonly maxNarrow: number;
  readonly durationMs: number;
  readonly stickyErrors: boolean;
  readonly width: number;
  readonly slide: boolean;
  readonly countdown: boolean;
};

export function toastsConfig(get: ReadSetting): ToastsConfig {
  return {
    ...textValues(TEXT, get),
    enabled: get(toastsEnabled),
    placement: get(toastsPlacement),
    max: get(toastsMax),
    maxNarrow: get(toastsMaxNarrow),
    durationMs: get(toastsDuration),
    stickyErrors: get(toastsStickyErrors),
    width: get(toastsWidth),
    slide: get(toastsSlide),
    countdown: get(toastsCountdown),
  };
}
