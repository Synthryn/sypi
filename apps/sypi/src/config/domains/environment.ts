import {
  MULTIPLEXER_SETTINGS,
  multiplexersConfig,
  type MultiplexersConfig,
} from "./multiplexers.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const environmentCopyOnSelect = choiceSetting({
  id: "environment.copyOnSelect",
  default: "auto",
  options: ["auto", "on", "off"] as const,
  description:
    "Copy the mouse selection to the clipboard when it ends (OSC 52, tmux and SSH aware). auto leaves it to hosts that copy themselves, such as tmux. Applies after the client remounts, which happens on change.",
  ui: { tab: "Behaviour", group: "Environment", label: "Copy on select" },
});
const ui = (label: string) => ({ tab: "Behaviour", group: "Environment", label });
const REMOUNT = " Applies after the client remounts, which happens on change.";
const environmentMouse = choiceSetting({
  id: "environment.mouse",
  default: "auto",
  options: ["auto", "capture", "passthrough"] as const,
  description: `Whether the app takes the mouse (clicks, wheel, selection in the transcript) or leaves it to the terminal for its own selection. auto decides from the terminal.${REMOUNT}`,
  ui: ui("Mouse"),
});
const environmentHyperlinks = choiceSetting({
  id: "environment.hyperlinks",
  default: "auto",
  options: ["auto", "on", "off"] as const,
  description: `Write links as clickable terminal hyperlinks (OSC 8). auto enables them for terminals known to support them.${REMOUNT}`,
  ui: ui("Hyperlinks"),
});
const environmentTextSizing = boolSetting({
  id: "environment.textSizing",
  default: false,
  description: `Draw top-level headings in replies at twice the size with Kitty's text sizing (OSC 66), when Headings is sized. Kitty only, outside tmux and Mosh; elsewhere headings keep their size.${REMOUNT}`,
  ui: ui("Large headings"),
});
const environmentResizeScrollback = choiceSetting({
  id: "environment.resizeScrollback",
  default: "preserve",
  options: ["preserve", "rebuild"] as const,
  description: `Zen mode, when the terminal width changes: preserve leaves the conversation above the footer as the terminal reflowed it; rebuild clears the screen and its scrollback (shell output from before SyPi too) and writes the last 500 messages again at the new width.${REMOUNT}`,
  ui: ui("Scrollback on resize"),
});
const environmentFrameBudgetMs = intSetting({
  id: "environment.frameBudgetMs",
  default: 16,
  min: 4,
  max: 100,
  description: `Target milliseconds per frame: a higher value repaints less often and saves CPU.${REMOUNT}`,
  ui: ui("Frame budget (ms)"),
});
const environmentRenderer = choiceSetting({
  id: "environment.renderer",
  default: "auto",
  options: ["auto", "kitty", "cell"] as const,
  description: `How frames are drawn: cell always uses terminal cells, kitty also opts in to Kitty graphics behind tmux, auto detects.${REMOUNT}`,
  ui: ui("Renderer"),
});
const environmentColorDepth = choiceSetting({
  id: "environment.colorDepth",
  default: "auto",
  options: ["auto", "monochrome", "ansi16", "ansi256", "truecolor"] as const,
  description: `Caps the colours the terminal reports; auto uses what it reports. NO_COLOR always wins.${REMOUNT}`,
  ui: ui("Colour depth"),
});
const environmentLocale = textSetting({
  id: "environment.locale",
  default: "",
  empty: true,
  description: `BCP 47 locale (such as de-DE) that components format and navigate for; empty follows the terminal environment.${REMOUNT}`,
  ui: ui("Locale"),
});
const environmentNotificationSequence = choiceSetting({
  id: "environment.notificationSequence",
  default: "auto",
  options: ["auto", "off"] as const,
  description: `The terminal notification sequence: auto follows the detected terminal, off sends none.${REMOUNT}`,
  ui: ui("Notification sequence"),
});
const environmentBusyIndicator = boolSetting({
  id: "environment.busyIndicator",
  default: false,
  description:
    "Show the terminal's busy indicator (OSC 9;4, a tab or taskbar spinner in terminals that draw one) while a turn runs. Under tmux it needs allow-passthrough.",
  ui: ui("Busy indicator"),
});
const environmentProgramStatus = choiceSetting({
  id: "environment.programStatus",
  default: "auto",
  options: ["auto", "on", "off"] as const,
  description:
    "Report whether the agent is working, waiting on you, done or failed over OSC 7501 (the Program Status Protocol), with its message, model, tokens and one record per child agent, for terminal tab indicators and agent inboxes. auto reports only inside a terminal that reads it (Rex). Under tmux it needs allow-passthrough.",
  ui: ui("Program status"),
});
const environmentCopyHosts = textSetting({
  id: "environment.copyHosts",
  default: "tmux,rex,herdr",
  empty: true,
  pattern:
    /^\s*(cmux|herdr|rex|screen|tmux|zellij)\s*(,\s*(cmux|herdr|rex|screen|tmux|zellij)\s*)*$/u,
  expect: "a comma-separated list of cmux, herdr, rex, screen, tmux or zellij",
  description: `Multiplexers and hosts that copy a selection themselves, so Copy on select set to auto leaves it to them.${REMOUNT}`,
  ui: ui("Hosts that copy"),
});
const environmentSshLabel = textSetting({
  id: "environment.sshLabel",
  default: "ssh {host}",
  description: "Host segment text over SSH; {host} is this machine's name.",
  ui: { tab: "Labels", group: "Environment", label: "SSH label" },
});

export const ENVIRONMENT_SETTINGS = [
  environmentCopyOnSelect,
  environmentMouse,
  environmentHyperlinks,
  environmentTextSizing,
  environmentResizeScrollback,
  environmentFrameBudgetMs,
  environmentRenderer,
  environmentColorDepth,
  environmentLocale,
  environmentNotificationSequence,
  environmentBusyIndicator,
  environmentProgramStatus,
  environmentCopyHosts,
  environmentSshLabel,
  ...MULTIPLEXER_SETTINGS,
] as const;

export interface EnvironmentConfig {
  readonly copyOnSelect: boolean | "auto";
  readonly mouse: "auto" | "capture" | "passthrough";
  readonly hyperlinks: boolean | "auto";
  readonly textSizing: boolean;
  readonly resizeScrollback: "preserve" | "rebuild";
  readonly frameBudgetMs: number;
  readonly renderer: "auto" | "kitty" | "cell";
  /** Absent: the terminal's own report. */
  readonly colorDepth?: "monochrome" | "ansi16" | "ansi256" | "truecolor";
  /** Absent: the terminal environment's locale. */
  readonly locale?: string;
  readonly notifications: "auto" | "off";
  readonly busyIndicator: boolean;
  readonly programStatus: "auto" | "on" | "off";
  readonly copyHosts: readonly ("cmux" | "herdr" | "rex" | "screen" | "tmux" | "zellij")[];
  readonly sshLabel: string;
  readonly multiplexers: MultiplexersConfig;
}

export function environmentConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): EnvironmentConfig {
  const mode = get(environmentCopyOnSelect);
  const links = get(environmentHyperlinks);
  const colorDepth = get(environmentColorDepth);
  const locale = get(environmentLocale);
  return {
    copyOnSelect: mode === "auto" ? "auto" : mode === "on",
    mouse: get(environmentMouse),
    hyperlinks: links === "auto" ? "auto" : links === "on",
    textSizing: get(environmentTextSizing),
    resizeScrollback: get(environmentResizeScrollback),
    frameBudgetMs: get(environmentFrameBudgetMs),
    renderer: get(environmentRenderer),
    ...(colorDepth === "auto" ? {} : { colorDepth }),
    ...(locale === "" ? {} : { locale }),
    notifications: get(environmentNotificationSequence),
    busyIndicator: get(environmentBusyIndicator),
    programStatus: get(environmentProgramStatus),
    copyHosts: get(environmentCopyHosts)
      .split(",")
      .map((host) => host.trim())
      .filter((host): host is EnvironmentConfig["copyHosts"][number] => host !== ""),
    sshLabel: get(environmentSshLabel),
    multiplexers: multiplexersConfig(get),
  };
}
