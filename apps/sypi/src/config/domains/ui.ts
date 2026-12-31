import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type ReadSetting,
} from "../registry.ts";
import { sessionPrivate } from "./privacy.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Controls", label });
const launchUi = (label: string) => ({
  tab: "Appearance",
  group: "Intro",
  label,
});

const mode = choiceSetting({
  id: "ui.mode",
  default: "full",
  options: ["full", "minimal", "zen", "inline"] as const,
  description:
    "Full: the windowed app with header, sidebars, panes and palette. Minimal: still a full-screen app, drawn like a classic CLI coding agent with a plain scrolling transcript with a statusline above the prompt and a slash menu below it. Zen: Full without the sidebars, so the conversation and composer take the width. Inline: runs under the shell prompt; finished conversation stays in the terminal's own scrollback and only a footer (live reply, approvals, message box, status) is redrawn, so find, outline, tour, sidebars, split view and transcript scrolling are off. All four have the same commands, keys and plugins.",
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
    "Keep every tap target at least ui.minTargetRows tall and ui.minTargetColumns wide: always, never, or auto (in a narrow window, as on a phone). Buttons on and around a waiting card are one row tall where its request needs the room.",
  ui: ui("Minimum tap target"),
});
export const touch = boolSetting({
  id: "ui.touch",
  default: false,
  description:
    "For tapping, as on a phone or tablet: keeps every tap target large (as ui.minTarget always) and always shows the newest reply's action bar (as messageActions.latest). Off leaves both settings in charge.",
  ui: ui("Touch"),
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
  default: "",
  empty: true,
  description:
    'A quiet hint above the text; {send} and {newline} become the keys bound to those actions, for example "{newline} newline". Empty shows none.',
  ui: { tab: "Composer", group: "Hint", label: "Hint text" },
});
const cliHintText = textSetting({
  id: "ui.cliHintText",
  default: "Shift+Tab effort",
  empty: true,
  description: "The hint at the right of the Minimal prompt while it is empty. Empty shows none.",
  ui: { tab: "Composer", group: "Hint", label: "Minimal hint text" },
});
const cliBusyHintText = textSetting({
  id: "ui.cliBusyHintText",
  default: "{stop} to interrupt",
  empty: true,
  description:
    "The hint at the right of the Minimal prompt while a turn is running; {stop} becomes the key that stops it. Empty shows none.",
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

const printOnExit = boolSetting({
  id: "ui.printOnExit",
  default: true,
  description:
    "When the app closes, print the last 10 turns of the conversation (your messages, the replies and one line per tool call) to the terminal so they stay in the scrollback. Off leaves only the resume hint. Nothing is printed for a private session or when output is not a terminal.",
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
  touch,
  minTarget,
  minTargetRows,
  minTargetColumns,
  labels,
  hints,
  hintText,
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
  printOnExit,
] as const;

export { launchPlayed, mode as uiMode };

export interface UiConfig {
  readonly mode: "full" | "minimal" | "zen" | "inline";
  readonly buttonSize: "regular" | "compact";
  readonly iconSize: "compact" | "regular" | "large";
  readonly headerSize: "auto" | "regular" | "compact";
  readonly minTarget: "auto" | "always" | "never";
  /** The Touch switch itself: what only it turns on (Minimal's More button and reply bar). */
  readonly touch: boolean;
  readonly minTargetRows: number;
  readonly minTargetColumns: number;
  readonly labels: "primary" | "all" | "none";
  readonly hints: boolean;
  readonly hintText: string;
  readonly cliHintText: string;
  readonly cliBusyHintText: string;
  readonly pageHints: boolean;
  readonly hintSeparator: string;
  readonly attachLabel: string;
  readonly modelLabel: string;
  readonly motionScale: number;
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

export function uiConfig(get: ReadSetting): UiConfig {
  // Inline writes into the terminal's scrollback, so a private session is drawn as Minimal there.
  const shown = get(mode) === "inline" && get(sessionPrivate) ? "minimal" : get(mode);
  return {
    mode: shown,
    buttonSize: get(buttonSize),
    iconSize: get(iconSize),
    headerSize: get(headerSize),
    minTarget: get(touch) ? "always" : get(minTarget),
    touch: get(touch),
    minTargetRows: get(minTargetRows),
    minTargetColumns: get(minTargetColumns),
    labels: get(labels),
    hints: get(hints),
    hintText: get(hintText),
    cliHintText: get(cliHintText),
    cliBusyHintText: get(cliBusyHintText),
    pageHints: get(pageHints),
    hintSeparator: get(hintSeparator),
    attachLabel: get(attachLabel),
    modelLabel: get(modelLabel),
    motionScale: get(motionScale),
    printOnExit: get(printOnExit),
  };
}

export function launchConfig(get: ReadSetting): LaunchConfig {
  return {
    mode: get(launchQuiet) ? "off" : get(launchMode),
    played: get(launchPlayed),
    durationMs: get(launchMs),
    resumeLast: get(launchResumeLast),
    quiet: get(launchQuiet),
  };
}
