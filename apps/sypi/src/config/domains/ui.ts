import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Controls", label });
const launchUi = (label: string) => ({
  tab: "Appearance",
  group: "Intro",
  label,
});

const mode = choiceSetting({
  id: "ui.mode",
  default: "full",
  options: ["full", "minimal", "zen"] as const,
  description:
    "Full: the windowed app with header, sidebars, panes and palette. Minimal: a classic CLI coding-agent look, a plain scrolling transcript with a statusline above the prompt and a slash menu below it. Zen: the conversation and a composer in a cell grid with one status line, nothing around them. All three have the same commands, keys and plugins.",
  ui: { tab: "Appearance", group: "Interface", label: "Interface" },
});
const buttonSize = choiceSetting({
  id: "ui.buttonSize",
  default: "regular",
  options: ["regular", "compact"] as const,
  description:
    "Height of buttons: regular is three rows (a row of padding above and below the label), compact one row for dense desktop use.",
  ui: ui("Button size"),
});
const iconSize = choiceSetting({
  id: "ui.iconSize",
  default: "regular",
  options: ["compact", "regular", "large"] as const,
  description:
    "Size of icon-only buttons: compact hugs the glyph, regular gives it the padding of a button, large is three rows tall and wider for easy clicking.",
  ui: ui("Icon button size"),
});
const headerSize = choiceSetting({
  id: "ui.headerSize",
  default: "auto",
  options: ["auto", "regular", "compact"] as const,
  description:
    "Height of the header: regular is as tall as the mark (gem.rows), compact one row. Auto is regular and falls back to compact in a short or small window.",
  ui: { tab: "Header", group: "Header", label: "Header size" },
});
const minTarget = choiceSetting({
  id: "ui.minTarget",
  default: "auto",
  options: ["auto", "always", "never"] as const,
  description:
    "Keep every tap target at least ui.minTargetRows tall and ui.minTargetColumns wide: always, never, or auto (in a narrow window, as on a phone).",
  ui: ui("Minimum tap target"),
});
const minTargetRows = intSetting({
  id: "ui.minTargetRows",
  default: 3,
  min: 1,
  max: 5,
  description: "Rows a tap target keeps while the minimum tap target applies.",
  ui: ui("Tap target rows"),
});
const minTargetColumns = intSetting({
  id: "ui.minTargetColumns",
  default: 6,
  min: 3,
  max: 20,
  description: "Columns a tap target keeps while the minimum tap target applies.",
  ui: ui("Tap target columns"),
});
const labels = choiceSetting({
  id: "ui.labels",
  default: "primary",
  options: ["primary", "all", "none"] as const,
  description:
    "Which buttons carry words next to their icon: only the primary action of a view, every button, or none (icons alone).",
  ui: ui("Button labels"),
});
const hints = boolSetting({
  id: "ui.hints",
  default: true,
  description: "Show a single quiet hint line (keys, tips) under the composer; off hides it.",
  ui: { tab: "Composer", group: "Hint", label: "Show hint line" },
});
const hintText = textSetting({
  id: "ui.hintText",
  default: "{newline} newline",
  empty: true,
  description:
    "The hint under the composer; {send} and {newline} become the keys bound to those actions. Empty shows none.",
  ui: { tab: "Composer", group: "Hint", label: "Hint text" },
});
const zenHintText = textSetting({
  id: "ui.zenHintText",
  default:
    "{send} send \u00b7 {newline} newline \u00b7 / commands \u00b7 @ files \u00b7 ctrl+k palette \u00b7 ctrl+, settings \u00b7 ctrl+alt+b panels",
  empty: true,
  description:
    "The hint under the Zen prompt, which has no Send button; {send} and {newline} become the keys bound to those actions. Empty shows none.",
  ui: { tab: "Composer", group: "Hint", label: "Zen hint text" },
});
const cliHintText = textSetting({
  id: "ui.cliHintText",
  default: "\u21e7\u21e5 effort",
  empty: true,
  description: "The hint at the right of the Minimal prompt while it is empty. Empty shows none.",
  ui: { tab: "Composer", group: "Hint", label: "Minimal hint text" },
});
const cliBusyHintText = textSetting({
  id: "ui.cliBusyHintText",
  default: "esc to interrupt",
  empty: true,
  description:
    "The hint at the right of the Minimal prompt while a turn is running. Empty shows none.",
  ui: { tab: "Composer", group: "Hint", label: "Minimal hint while running" },
});
const pageHints = boolSetting({
  id: "ui.pageHints",
  default: true,
  description:
    "Show the one quiet line of key hints at the foot of a page or dialog (Settings, onboarding, library); off hides it. A narrow window never shows it.",
  ui: ui("Show page hints"),
});
const hintSeparator = textSetting({
  id: "ui.hintSeparator",
  default: "  \u00b7  ",
  description: "What stands between the keys of a page's hint line.",
  ui: ui("Hint separator"),
});
const attachLabel = textSetting({
  id: "ui.attachLabel",
  default: "Attach",
  description: "The composer's attach icon button: accessible name.",
  ui: ui("Attach button label"),
});
const modelLabel = textSetting({
  id: "ui.modelLabel",
  default: "Model",
  description: "The composer's model icon button: accessible name.",
  ui: ui("Model button label"),
});
const motionScale = intSetting({
  id: "ui.motionScale",
  default: 100,
  min: 0,
  max: 400,
  description:
    "Speed of transitions in percent of the theme's durations: 200 takes twice as long, 0 makes them instant.",
  ui: ui("Motion length"),
});

const launchMode = choiceSetting({
  id: "launch.mode",
  default: "first",
  options: ["first", "every", "off"] as const,
  description:
    "The short intro (mark and title fading in) after the app opens: on the first launch only, on every launch, or never. Reduced motion skips it.",
  ui: launchUi("Intro"),
});
const launchPlayed = boolSetting({
  id: "launch.played",
  default: false,
  scopes: ["global", "live"],
  description: "The first-launch intro has played. It is set by the app; clear it to see it again.",
  ui: launchUi("Intro played"),
});
const launchMs = intSetting({
  id: "launch.durationMs",
  default: 1600,
  min: 200,
  max: 6000,
  description: "How long the intro takes, in milliseconds.",
  ui: launchUi("Intro length"),
});

const launchResumeLast = boolSetting({
  id: "launch.resumeLast",
  default: false,
  description:
    "Start in the most recent session of this workspace instead of a new one. Off opens a new session on every launch.",
  ui: { tab: "Appearance", group: "Launch", label: "Resume last session" },
});

const fullOnlyToast = textSetting({
  id: "ui.fullOnlyToast",
  default: "{action} is part of the Full interface. /ui switches to it.",
  description:
    "Toast for a key or command that only the Full interface has (focus mode, the sidebars), pressed in Zen; {action} names it.",
  ui: ui("Full-only notice"),
});

const printOnExit = boolSetting({
  id: "ui.printOnExit",
  default: false,
  description:
    "When the app closes, print the conversation (your messages, the replies and one line per tool call) to the terminal so it stays in the scrollback. Nothing is printed when output is not a terminal.",
  ui: { tab: "Behaviour", group: "Quit", label: "Print transcript on exit" },
});

export const launchQuiet = boolSetting({
  id: "launch.quiet",
  default: false,
  description:
    "Start without ceremony: no landing artwork, no intro and no startup chatter on the home page (the folder line and the tip). Overrides the landing, the intro and the home tips.",
  ui: { tab: "Appearance", group: "Launch", label: "Quiet startup" },
});

export const UI_SETTINGS = [
  mode,
  buttonSize,
  iconSize,
  headerSize,
  minTarget,
  minTargetRows,
  minTargetColumns,
  labels,
  hints,
  hintText,
  zenHintText,
  cliHintText,
  cliBusyHintText,
  pageHints,
  hintSeparator,
  attachLabel,
  modelLabel,
  motionScale,
  launchMode,
  launchPlayed,
  launchMs,
  launchResumeLast,
  launchQuiet,
  fullOnlyToast,
  printOnExit,
] as const;

export { launchPlayed, mode as uiMode };

export interface UiConfig {
  readonly mode: "full" | "minimal" | "zen";
  readonly buttonSize: "regular" | "compact";
  readonly iconSize: "compact" | "regular" | "large";
  readonly headerSize: "auto" | "regular" | "compact";
  readonly minTarget: "auto" | "always" | "never";
  readonly minTargetRows: number;
  readonly minTargetColumns: number;
  readonly labels: "primary" | "all" | "none";
  readonly hints: boolean;
  readonly hintText: string;
  readonly zenHintText: string;
  readonly cliHintText: string;
  readonly cliBusyHintText: string;
  readonly pageHints: boolean;
  readonly hintSeparator: string;
  readonly attachLabel: string;
  readonly modelLabel: string;
  readonly motionScale: number;
  readonly fullOnlyToast: string;
  readonly printOnExit: boolean;
}

export interface LaunchConfig {
  readonly mode: "first" | "every" | "off";
  readonly played: boolean;
  readonly durationMs: number;
  readonly resumeLast: boolean;
  /** `launch.quiet`: `mode` then reads `off`, and the landing and the home chatter are not shown. */
  readonly quiet: boolean;
}

export function uiConfig(get: <T>(definition: SettingDefinition<T>) => T): UiConfig {
  return {
    mode: get(mode),
    buttonSize: get(buttonSize),
    iconSize: get(iconSize),
    headerSize: get(headerSize),
    minTarget: get(minTarget),
    minTargetRows: get(minTargetRows),
    minTargetColumns: get(minTargetColumns),
    labels: get(labels),
    hints: get(hints),
    hintText: get(hintText),
    zenHintText: get(zenHintText),
    cliHintText: get(cliHintText),
    cliBusyHintText: get(cliBusyHintText),
    pageHints: get(pageHints),
    hintSeparator: get(hintSeparator),
    attachLabel: get(attachLabel),
    modelLabel: get(modelLabel),
    motionScale: get(motionScale),
    fullOnlyToast: get(fullOnlyToast),
    printOnExit: get(printOnExit),
  };
}

export function launchConfig(get: <T>(definition: SettingDefinition<T>) => T): LaunchConfig {
  return {
    mode: get(launchQuiet) ? "off" : get(launchMode),
    played: get(launchPlayed),
    durationMs: get(launchMs),
    resumeLast: get(launchResumeLast),
    quiet: get(launchQuiet),
  };
}
