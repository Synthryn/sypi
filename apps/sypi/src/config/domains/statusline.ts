import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import {
  STATUSLINE_STYLE_SETTINGS,
  statuslineStyleConfig,
  type StatuslineStyleConfig,
} from "./statusline-style.ts";

const IDS = /^(\s*[a-z][a-z0-9.-]*\s*(,\s*[a-z][a-z0-9.-]*\s*)*)?$/u;

const ids = (key: string, value: string, description: string, label: string) =>
  textSetting({
    id: `statusline.${key}`,
    default: value,
    empty: true,
    pattern: IDS,
    expect: "a comma-separated list of segment ids",
    description,
    ui: { tab: "Appearance", group: "Status line", label },
  });

const text = (key: string, value: string, description: string, label: string, empty = true) =>
  textSetting({
    id: `statusline.${key}`,
    default: value,
    empty,
    description,
    ui: { tab: "Text", group: "Status line", label },
  });

export const statuslineLeft = ids(
  "left",
  "runtime,workspace",
  "Segments in the left group, in order. A segment left out of both groups is hidden. The profile and the model are in the header by default; add `profile` or `model` here to repeat them.",
  "Left segments",
);
export const statuslineRight = ids(
  "right",
  "mode,plan,subscription,context,agents,jobs,notifications,run,theme,host",
  "Segments in the right group, in order. A segment left out of both groups is hidden.",
  "Right segments",
);
export const statuslinePriority = ids(
  "priority",
  "runtime,mode,plan,subscription,run,host,agents,jobs,notifications,git,context,model,clock,cost,profile,workspace,theme,versions,load,battery",
  "Segments from most to least important; on a narrow terminal the last ones drop first. The host segment (empty on a local terminal) ranks high so a remote session keeps naming its machine.",
  "Truncation priority",
);
export const statuslineUnlisted = choiceSetting({
  id: "statusline.unlisted",
  default: "right",
  options: ["right", "left", "hidden"] as const,
  description:
    "Where segments that plugins add, and that neither group lists, appear: the end of the right or left group, or nowhere.",
  ui: { tab: "Appearance", group: "Status line", label: "Plugin segments" },
});
export const statuslineSeparator = text(
  "separator",
  "  \u00b7  ",
  "Drawn between segments of a group.",
  "Separator",
);
export const statuslineChips = boolSetting({
  id: "statusline.chips",
  default: false,
  description: "Draw each segment as a small filled chip instead of text joined by the separator.",
  ui: { tab: "Appearance", group: "Status line", label: "Segments as chips" },
});
export const statuslineTones = boolSetting({
  id: "statusline.tones",
  default: true,
  description:
    "Colour a segment a package marked info, success, warning or danger with that theme colour.",
  ui: { tab: "Appearance", group: "Status line", label: "Tone colours" },
});
export const statuslineEllipsis = text(
  "ellipsis",
  "\u2026",
  "Marks a shortened workspace path.",
  "Ellipsis",
);
export const statuslineWorkspaceMax = intSetting({
  id: "statusline.workspaceMax",
  default: 28,
  min: 4,
  max: 200,
  description: "Longest workspace path, in cells, before its leading folders are dropped.",
  ui: { tab: "Appearance", group: "Status line", label: "Workspace width" },
});
export const statuslineRuntimeLabel = text(
  "runtimeLabel",
  "runtime",
  "Text of the runtime segment while attached.",
  "Runtime label",
);
export const statuslineHostJoin = text(
  "hostJoin",
  "+",
  "Joins the host facts (ssh, tmux...) in the host segment.",
  "Host joiner",
);
export const statuslineRunIdle = text(
  "runIdle",
  "idle",
  "Run segment with no active run.",
  "Run: idle",
);
export const statuslineRunRunning = text(
  "runRunning",
  "running",
  "Run segment while a run is active.",
  "Run: running",
);
export const statuslineRunFailed = text(
  "runFailed",
  "failed",
  "Run segment after a failed run.",
  "Run: failed",
);
export const statuslineRunCancelled = text(
  "runCancelled",
  "cancelled",
  "Run segment after a cancelled run.",
  "Run: cancelled",
);

export const STATUSLINE_SETTINGS = [
  statuslineLeft,
  statuslineRight,
  statuslinePriority,
  statuslineUnlisted,
  statuslineSeparator,
  statuslineChips,
  statuslineTones,
  statuslineEllipsis,
  statuslineWorkspaceMax,
  statuslineRuntimeLabel,
  statuslineHostJoin,
  statuslineRunIdle,
  statuslineRunRunning,
  statuslineRunFailed,
  statuslineRunCancelled,
  ...STATUSLINE_STYLE_SETTINGS,
] as const;

export interface StatuslineConfig extends StatuslineStyleConfig {
  readonly left: readonly string[];
  readonly right: readonly string[];
  readonly priority: readonly string[];
  readonly unlisted: "right" | "left" | "hidden";
  readonly separator: string;
  readonly chips: boolean;
  readonly tones: boolean;
  readonly ellipsis: string;
  readonly workspaceMax: number;
  readonly runtimeLabel: string;
  readonly hostJoin: string;
  readonly run: {
    readonly idle: string;
    readonly running: string;
    readonly failed: string;
    readonly cancelled: string;
  };
}

const list = (value: string): readonly string[] =>
  value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

export function statuslineConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): StatuslineConfig {
  return {
    ...statuslineStyleConfig(get),
    left: list(get(statuslineLeft)),
    right: list(get(statuslineRight)),
    priority: list(get(statuslinePriority)),
    unlisted: get(statuslineUnlisted),
    separator: get(statuslineSeparator),
    chips: get(statuslineChips),
    tones: get(statuslineTones),
    ellipsis: get(statuslineEllipsis),
    workspaceMax: get(statuslineWorkspaceMax),
    runtimeLabel: get(statuslineRuntimeLabel),
    hostJoin: get(statuslineHostJoin),
    run: {
      idle: get(statuslineRunIdle),
      running: get(statuslineRunRunning),
      failed: get(statuslineRunFailed),
      cancelled: get(statuslineRunCancelled),
    },
  };
}
