import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type ReadSetting,
} from "../registry.ts";
import { PRESETS } from "../../features/statusline/presets.ts";
import {
  SEGMENT_IDS,
  STATUSLINE_STYLE_SETTINGS,
  segmentList,
  statuslineGap,
  statuslineStyleConfig,
  type StatuslineStyleConfig,
} from "./statusline-style.ts";

const ids = (key: string, value: string, description: string, label: string) =>
  textSetting({
    id: `statusline.${key}`,
    default: value,
    empty: true,
    pattern: SEGMENT_IDS,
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
    ui: { tab: "Labels", group: "Status line", label },
  });

const statuslinePreset = choiceSetting({
  id: "statusline.preset",
  default: "custom",
  options: ["custom", ...PRESETS.map((preset) => preset.id)],
  description: `A whole bar in one choice: ${PRESETS.map((preset) => (preset.blurb === undefined ? preset.id : `${preset.id} (${preset.blurb})`)).join(", ")} replace the left, centre and right segments, the separator and chips with that preset's; custom uses your own settings below.`,
  ui: { tab: "Appearance", group: "Status line", label: "Preset" },
});
const statuslinePluginStatus = boolSetting({
  id: "statusline.pluginStatus",
  default: true,
  description:
    "Show the status segments that installed packages publish (for example hook or job status).",
  ui: { tab: "Appearance", group: "Status line", label: "Package status" },
});
const statuslineTransparent = boolSetting({
  id: "statusline.transparent",
  default: false,
  description:
    "Draw the status line with no background of its own, so the page colour behind it shows through.",
  ui: { tab: "Appearance", group: "Status line", label: "No background" },
});
const statuslineLeft = ids(
  "left",
  "runtime,workspace",
  "Segments in the left group, in order. A segment left out of both groups is hidden.",
  "Left segments",
);
const statuslineRight = ids(
  "right",
  "mode,plan,subscription,agents,jobs,notifications,run,host,privacy,git,context,model,clock,cost,profile",
  "Segments in the right group, in order. A segment left out of both groups is hidden.",
  "Right segments",
);
const statuslinePriority = ids(
  "priority",
  "runtime,privacy,mode,context,plan,subscription,run,host,agents,jobs,notifications,model,clock,profile,workspace,git,diff,cost,theme,versions,load,battery",
  "Segments from most to least important; on a narrow terminal the last ones drop first. The private and offline notice ranks high so it stays on a phone, and the host segment (empty on a local terminal) ranks high so a remote session keeps naming its machine, though a long machine name is cut short, or goes, before the folder, branch, context use or model does. The branch, line counts and cost are read after the bar is drawn, so they rank under the folder and take only room left over.",
  "Truncation priority",
);
const statuslineUnlisted = choiceSetting({
  id: "statusline.unlisted",
  default: "right",
  options: ["right", "left", "hidden"] as const,
  description:
    "Where segments that plugins add, and that neither group lists, appear: the end of the right or left group, or nowhere.",
  ui: { tab: "Appearance", group: "Status line", label: "Plugin segments" },
});
const statuslineSeparator = text(
  "separator",
  "  \u00b7  ",
  "Drawn between segments of a group when Separator style is custom.",
  "Separator",
);
const statuslineChips = boolSetting({
  id: "statusline.chips",
  default: false,
  description: "Draw each segment as a small filled chip instead of text joined by the separator.",
  ui: { tab: "Appearance", group: "Status line", label: "Segments as chips" },
});
const statuslineTones = boolSetting({
  id: "statusline.tones",
  default: true,
  description:
    "Colour a segment a package marked info, success, warning or danger with that theme colour.",
  ui: { tab: "Appearance", group: "Status line", label: "Tone colours" },
});
const statuslineEllipsis = text(
  "ellipsis",
  "\u2026",
  "Marks a shortened workspace path.",
  "Ellipsis",
);
const statuslineOverflowLabel = text(
  "overflowLabel",
  "\u2026",
  "Text of the chip that stands for plugin segments the width pushed out; {count} is how many.",
  "Overflow label",
);
const statuslineWorkspaceMax = intSetting({
  id: "statusline.workspaceMax",
  default: 28,
  min: 4,
  max: 200,
  description: "Longest workspace path, in cells, before its leading folders are dropped.",
  ui: { tab: "Appearance", group: "Status line", label: "Workspace width" },
});
const statuslineRuntimeLabel = text(
  "runtimeLabel",
  "runtime",
  "Text of the runtime segment while attached.",
  "Runtime label",
);
const statuslineHostJoin = text(
  "hostJoin",
  "+",
  "Joins the host facts (ssh, tmux...) in the host segment.",
  "Host joiner",
);
const statuslineLocalHost = text(
  "localHost",
  "",
  "Name of this machine in the host segment. Empty uses the machine's own short host name.",
  "This machine's name",
);
const statuslineRuntimeHost = text(
  "runtimeHost",
  "",
  "Name of the machine the runtime runs on when it is not this one; the host segment joins it after this machine's name. Empty names none.",
  "Runtime machine",
);
const statuslineMachineName = choiceSetting({
  id: "statusline.machineName",
  default: "full",
  options: ["full", "short", "hidden"] as const,
  description:
    "How the host segment shows machine names, which often hold your account name: in full, cut to the first letter, or not at all. ssh, mosh and the multiplexer still show.",
  ui: { tab: "Appearance", group: "Status line", label: "Machine name" },
});
const statuslineRunIdle = text("runIdle", "idle", "Run segment with no active run.", "Run: idle");
const statuslineRunRunning = text(
  "runRunning",
  "running",
  "Run segment while a run is active.",
  "Run: running",
);
const statuslineRunFailed = text(
  "runFailed",
  "failed",
  "Run segment after a failed run.",
  "Run: failed",
);

export const STATUSLINE_SETTINGS = [
  statuslinePreset,
  statuslinePluginStatus,
  statuslineTransparent,
  statuslineLeft,
  statuslineRight,
  statuslinePriority,
  statuslineUnlisted,
  statuslineSeparator,
  statuslineChips,
  statuslineTones,
  statuslineEllipsis,
  statuslineOverflowLabel,
  statuslineWorkspaceMax,
  statuslineRuntimeLabel,
  statuslineHostJoin,
  statuslineLocalHost,
  statuslineRuntimeHost,
  statuslineMachineName,
  statuslineRunIdle,
  statuslineRunRunning,
  statuslineRunFailed,
  ...STATUSLINE_STYLE_SETTINGS,
] as const;

export interface StatuslineConfig extends StatuslineStyleConfig {
  readonly left: readonly string[];
  readonly right: readonly string[];
  readonly priority: readonly string[];
  readonly unlisted: "right" | "left" | "hidden";
  readonly pluginStatus: boolean;
  readonly transparent: boolean;
  readonly separator: string;
  /** `rule` draws a line across the gap between the left and right groups. */
  readonly gap: "blank" | "rule";
  readonly chips: boolean;
  readonly tones: boolean;
  readonly ellipsis: string;
  readonly overflowLabel: string;
  readonly workspaceMax: number;
  readonly runtimeLabel: string;
  readonly hostJoin: string;
  readonly localHost: string;
  readonly runtimeHost: string;
  readonly machineName: "full" | "short" | "hidden";
  readonly run: {
    readonly idle: string;
    readonly running: string;
    readonly failed: string;
    /** While a tool call waits for an answer; not a setting. */
    readonly approval: string;
  };
}

export function statuslineConfig(get: ReadSetting): StatuslineConfig {
  const preset = PRESETS.find((entry) => entry.id === get(statuslinePreset));
  const style = statuslineStyleConfig(get);
  return {
    ...style,
    pluginStatus: get(statuslinePluginStatus),
    transparent: get(statuslineTransparent),
    left: segmentList(get(statuslineLeft)),
    right: segmentList(get(statuslineRight)),
    priority: segmentList(get(statuslinePriority)),
    unlisted: get(statuslineUnlisted),
    separator: get(statuslineSeparator),
    chips: get(statuslineChips),
    tones: get(statuslineTones),
    ellipsis: get(statuslineEllipsis),
    overflowLabel: get(statuslineOverflowLabel),
    workspaceMax: get(statuslineWorkspaceMax),
    runtimeLabel: get(statuslineRuntimeLabel),
    hostJoin: get(statuslineHostJoin),
    localHost: get(statuslineLocalHost),
    runtimeHost: get(statuslineRuntimeHost),
    machineName: get(statuslineMachineName),
    run: {
      idle: get(statuslineRunIdle),
      running: get(statuslineRunRunning),
      failed: get(statuslineRunFailed),
      approval: "needs approval",
    },
    ...(preset === undefined
      ? {}
      : {
          left: segmentList(preset.values.left),
          center: segmentList(preset.values.center),
          right: segmentList(preset.values.right),
          separator: preset.values.separator,
          chips: preset.values.chips,
          density: preset.values.density,
          separatorStyle: preset.style ?? "custom",
          gitDetail: preset.gitDetail ?? style.gitDetail,
          workspaceStyle: preset.workspaceStyle ?? style.workspaceStyle,
          segmentIcons: { ...preset.icons, ...style.segmentIcons },
          segmentTones: { ...preset.tones, ...style.segmentTones },
        }),
    gap: preset?.rule === true || get(statuslineGap) === "rule" ? "rule" : "blank",
  };
}
