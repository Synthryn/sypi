import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";

const MODES = ["auto", "on", "off"] as const;
export type MultiplexerMode = (typeof MODES)[number];

const ui = (label: string) => ({ tab: "Behaviour", group: "Multiplexers", label });

const mode = (id: string, label: string, what: string) =>
  choiceSetting({
    id: `multiplexers.${id}`,
    default: "auto",
    options: MODES,
    description: `${what} auto uses the multiplexer SyPi runs inside (tmux, zellij, herdr, cmux or rex) when its command is installed and falls back to the built-in way; on never falls back and says why it cannot; off always uses the built-in way.`,
    ui: ui(label),
  });

const text = (id: string, value: string, label: string, description: string) =>
  textSetting({
    id: `multiplexers.${id}`,
    default: value,
    empty: true,
    description,
    ui: ui(label),
  });

export const multiplexersPanes = mode(
  "panes",
  "Programs in native panes",
  "Open lazygit, Neovim and a shell as a pane or tab of the multiplexer instead of the embedded pane.",
);
export const multiplexersJobs = mode(
  "jobs",
  "Job output in a native pane",
  "Open a background job's live output as a pane of the multiplexer.",
);
export const multiplexersAgents = mode(
  "agents",
  "Agent view in a native pane",
  "Open a child agent's live transcript as a pane of the multiplexer.",
);
export const multiplexersTitles = mode(
  "titles",
  "Pane and tab titles",
  "Name this pane or tab after the session and its state, and restore the name on exit.",
);
export const multiplexersNotices = mode(
  "notices",
  "Notifications",
  "Also show notices through the multiplexer's own message line or notification (tmux, herdr, cmux).",
);
export const multiplexersPlacement = choiceSetting({
  id: "multiplexers.placement",
  default: "split",
  options: ["split", "tab"] as const,
  description: "Whether a native pane is a split next to this one or a new tab (tmux: window).",
  ui: ui("Placement"),
});
export const multiplexersDirection = choiceSetting({
  id: "multiplexers.direction",
  default: "right",
  options: ["right", "down"] as const,
  description: "Which side of this pane a native split opens on.",
  ui: ui("Split direction"),
});
export const multiplexersPercent = intSetting({
  id: "multiplexers.splitPercent",
  default: 50,
  min: 10,
  max: 90,
  description: "Share of the space a native split takes (tmux, herdr, rex).",
  ui: ui("Split size"),
});
export const multiplexersFocus = boolSetting({
  id: "multiplexers.focusNew",
  default: true,
  description: "Move focus to a native pane when it opens.",
  ui: ui("Focus new pane"),
});
export const multiplexersTitleTarget = choiceSetting({
  id: "multiplexers.titleTarget",
  default: "pane",
  options: ["pane", "tab"] as const,
  description: "Whether the title names this pane or its tab (tmux: window).",
  ui: ui("Title target"),
});
export const multiplexersTitleFormat = text(
  "titleFormat",
  "{title} · {status}",
  "Title format",
  "Pane title; {title} is the session title, {status} one of the status texts below.",
);
export const multiplexersStatusRunning = text(
  "statusRunning",
  "running",
  "Running status",
  "Title status while the agent works.",
);
export const multiplexersStatusWaiting = text(
  "statusWaiting",
  "waiting for approval",
  "Waiting status",
  "Title status while an approval waits for you.",
);
export const multiplexersStatusIdle = text(
  "statusIdle",
  "ready",
  "Idle status",
  "Title status while nothing runs.",
);
export const multiplexersShell = sensitive(
  text(
    "shellCommand",
    "",
    "Shell command",
    "Program of the shell pane; empty is your login shell.",
  ),
);
export const multiplexersLayoutEditor = boolSetting({
  id: "multiplexers.layoutEditor",
  default: true,
  description: "The workspace layout opens the editor pane.",
  ui: ui("Layout: editor"),
});
export const multiplexersLayoutGit = boolSetting({
  id: "multiplexers.layoutGit",
  default: true,
  description: "The workspace layout opens the git pane.",
  ui: ui("Layout: git"),
});
export const multiplexersUnavailable = text(
  "unavailable",
  "{reason}",
  "Unavailable message",
  "Shown when a native pane was asked for but cannot open; {reason} says why.",
);

export const MULTIPLEXER_SETTINGS = [
  multiplexersPanes,
  multiplexersJobs,
  multiplexersAgents,
  multiplexersTitles,
  multiplexersNotices,
  multiplexersPlacement,
  multiplexersDirection,
  multiplexersPercent,
  multiplexersFocus,
  multiplexersTitleTarget,
  multiplexersTitleFormat,
  multiplexersStatusRunning,
  multiplexersStatusWaiting,
  multiplexersStatusIdle,
  multiplexersShell,
  multiplexersLayoutEditor,
  multiplexersLayoutGit,
  multiplexersUnavailable,
] as const;

export interface MultiplexersConfig {
  readonly panes: MultiplexerMode;
  readonly jobs: MultiplexerMode;
  readonly agents: MultiplexerMode;
  readonly titles: MultiplexerMode;
  readonly notices: MultiplexerMode;
  readonly placement: "split" | "tab";
  readonly direction: "right" | "down";
  readonly splitPercent: number;
  readonly focusNew: boolean;
  readonly titleTarget: "pane" | "tab";
  readonly titleFormat: string;
  readonly statusRunning: string;
  readonly statusWaiting: string;
  readonly statusIdle: string;
  readonly shellCommand: string;
  readonly layoutEditor: boolean;
  readonly layoutGit: boolean;
  readonly unavailable: string;
}

export function multiplexersConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): MultiplexersConfig {
  return {
    panes: get(multiplexersPanes),
    jobs: get(multiplexersJobs),
    agents: get(multiplexersAgents),
    titles: get(multiplexersTitles),
    notices: get(multiplexersNotices),
    placement: get(multiplexersPlacement),
    direction: get(multiplexersDirection),
    splitPercent: get(multiplexersPercent),
    focusNew: get(multiplexersFocus),
    titleTarget: get(multiplexersTitleTarget),
    titleFormat: get(multiplexersTitleFormat),
    statusRunning: get(multiplexersStatusRunning),
    statusWaiting: get(multiplexersStatusWaiting),
    statusIdle: get(multiplexersStatusIdle),
    shellCommand: get(multiplexersShell),
    layoutEditor: get(multiplexersLayoutEditor),
    layoutGit: get(multiplexersLayoutGit),
    unavailable: get(multiplexersUnavailable),
  };
}
