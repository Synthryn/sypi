import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const ID = "[a-z][a-z0-9.-]*";
export const SEGMENT_IDS = new RegExp(`^(\\s*${ID}\\s*(,\\s*${ID}\\s*)*)?$`, "u");
/** `id=value` pairs; a value has no space, comma or equals sign. */
const pairs = (value: string): RegExp =>
  new RegExp(`^(\\s*${ID}\\s*=\\s*${value}\\s*(,\\s*${ID}\\s*=\\s*${value}\\s*)*)?$`, "u");
export const POSITIONS = ["top", "bottom", "side"] as const;

export const TONES = ["neutral", "info", "success", "warning", "danger", "accent"] as const;
export const SEPARATOR_STYLES = [
  "custom",
  "pipe",
  "slash",
  "powerline",
  "powerline-thin",
  "block",
  "ascii",
  "none",
] as const;
export type SeparatorStyle = (typeof SEPARATOR_STYLES)[number];
export const MODEL_FORMATS = [
  "name",
  "id",
  "id+effort",
  "short",
  "short+effort",
  "short+provider",
] as const;
export type ModelFormat = (typeof MODEL_FORMATS)[number];
export const GIT_DETAILS = ["count", "split", "none"] as const;
export const WORKSPACE_STYLES = ["path", "name", "short"] as const;
const HEX = "#[0-9a-fA-F]{6}";

const ui = (label: string) => ({ tab: "Appearance", group: "Status line", label });
const ids = (key: string, description: string, label: string) =>
  textSetting({
    id: `statusline.${key}`,
    default: "",
    empty: true,
    pattern: SEGMENT_IDS,
    expect: "a comma-separated list of segment ids",
    description,
    ui: ui(label),
  });

const statuslineCenter = ids(
  "center",
  "Segments in the centre group, in order, drawn between the left and right groups.",
  "Centre segments",
);
const statuslineNarrowBelow = intSetting({
  id: "statusline.narrowBelow",
  default: 60,
  min: 10,
  max: 400,
  description:
    "Below this many columns (a phone) the narrow lists below replace the left, centre and right lists, when any of them is set.",
  ui: ui("Narrow below"),
});
const statuslineNarrowLeft = ids(
  "narrowLeft",
  "Left group on a narrow terminal. The three narrow lists are all empty to keep the wide layout.",
  "Narrow: left",
);
const statuslineNarrowCenter = ids(
  "narrowCenter",
  "Centre group on a narrow terminal.",
  "Narrow: centre",
);
const statuslineNarrowRight = ids(
  "narrowRight",
  "Right group on a narrow terminal.",
  "Narrow: right",
);
const statuslineDensity = choiceSetting({
  id: "statusline.density",
  default: "comfortable",
  options: ["compact", "comfortable", "spacious"] as const,
  description: "Cells of padding at each end of the bar: 1, 2 or 3.",
  ui: ui("Density"),
});
const statuslineSegmentTones = textSetting({
  id: "statusline.segmentTones",
  default: "",
  empty: true,
  pattern: pairs(`(${TONES.join("|")}|${HEX})`),
  expect: `id=tone or id=#rrggbb pairs, tone one of ${TONES.join(", ")} (e.g. model=accent,run=#88ccff)`,
  description:
    "Colour of a segment, as `id=tone` or `id=#rrggbb` pairs. Tones are neutral, info, success, warning, danger and accent; a pair wins over the colour a segment asks for.",
  ui: ui("Segment colours"),
});
const statuslineSegmentIcons = textSetting({
  id: "statusline.segmentIcons",
  default: "",
  empty: true,
  pattern: pairs("[^,=\\s]+"),
  expect: "id=glyph pairs (e.g. model=✦,workspace=▸)",
  description: "A glyph drawn before a segment's text, as `id=glyph` pairs.",
  ui: ui("Segment icons"),
});
const statuslineFocusMinutes = intSetting({
  id: "statusline.focusMinutes",
  default: 25,
  min: 1,
  max: 180,
  description: "Length of a focus session started without a number of minutes.",
  ui: ui("Focus minutes"),
});
const statuslinePosition = choiceSetting({
  id: "statusline.position",
  default: "bottom",
  options: POSITIONS,
  description:
    "Where the status line sits: a bar above the conversation, a bar below the composer, or a column at the right edge listing one segment per row.",
  ui: ui("Position"),
});
const statuslineSideWidth = intSetting({
  id: "statusline.sideWidth",
  default: 28,
  min: 16,
  max: 60,
  description:
    "Columns of the side status line; text longer than the column is cut with an ellipsis.",
  ui: ui("Side width"),
});
const statuslineForeground = textSetting({
  id: "statusline.foreground",
  default: "",
  empty: true,
  pattern: new RegExp(`^(${HEX})?$`, "u"),
  expect: "a #rrggbb colour, or empty for the theme's",
  description: "Text colour of the whole bar, as #rrggbb. Empty uses the theme.",
  ui: ui("Bar text colour"),
});
const statuslineBackground = textSetting({
  id: "statusline.background",
  default: "",
  empty: true,
  pattern: new RegExp(`^(${HEX})?$`, "u"),
  expect: "a #rrggbb colour, or empty for the theme's",
  description: "Fill of the whole bar, as #rrggbb. Empty uses the theme; Transparent wins over it.",
  ui: ui("Bar fill colour"),
});
const statuslineSegmentFills = textSetting({
  id: "statusline.segmentFills",
  default: "",
  empty: true,
  pattern: pairs(HEX),
  expect: "id=#rrggbb pairs (e.g. git=#203040)",
  description: "Fill behind a segment, as `id=#rrggbb` pairs.",
  ui: ui("Segment fills"),
});
export const statuslineGap = choiceSetting({
  id: "statusline.gap",
  default: "blank",
  options: ["blank", "rule"] as const,
  description:
    "What fills the space between the left and the right segments: blank, or a thin line across it as Oh My Pi draws its bar. The omp preset always draws the line.",
  ui: ui("Gap between groups"),
});
const statuslineSeparatorStyle = choiceSetting({
  id: "statusline.separatorStyle",
  default: "custom",
  options: SEPARATOR_STYLES,
  description:
    "What sits between segments: pipe, slash, powerline (needs a symbol font), powerline-thin, block, ascii (a plain > in any mode), none, or custom (the Separator text). ASCII mode draws plain stand-ins.",
  ui: ui("Separator style"),
});
const statuslineModelFormat = choiceSetting({
  id: "statusline.modelFormat",
  default: "name",
  options: MODEL_FORMATS,
  description:
    "How the model segment reads: name (the model with its effort, as the Effort format words it), id (the model id alone), id+effort, short (provider prefix and date or version suffix dropped), short+effort, short+provider (short with the provider after it).",
  ui: ui("Model format"),
});

const statuslineProviderIcon = boolSetting({
  id: "statusline.providerIcon",
  default: false,
  description:
    "Draw the provider's icon (from the icon pack) before the model's name in the model segment.",
  ui: ui("Provider icon"),
});

const statuslineGitBranch = boolSetting({
  id: "statusline.gitBranch",
  default: true,
  description: "Name the branch in the git segment; off leaves only the change and sync marks.",
  ui: ui("Git branch"),
});
const statuslineGitDetail = choiceSetting({
  id: "statusline.gitDetail",
  default: "count",
  options: GIT_DETAILS,
  description:
    "How the git segment counts changed paths: count (one \u00b1n total), split (+staged ~unstaged ?untracked, as Oh My Pi shows them) or none.",
  ui: ui("Git changes"),
});
const statuslineClockSeconds = boolSetting({
  id: "statusline.clockSeconds",
  default: false,
  description: "Show seconds in the clock segment.",
  ui: ui("Clock seconds"),
});
const statuslineWorkspaceStyle = choiceSetting({
  id: "statusline.workspaceStyle",
  default: "path",
  options: WORKSPACE_STYLES,
  description:
    "How the workspace segment names the folder: path (home as ~, cut to Workspace width), name (the folder alone) or short (leading folders as their first letter, as Oh My Pi abbreviates).",
  ui: ui("Workspace style"),
});

export const STATUSLINE_STYLE_SETTINGS = [
  statuslineGitBranch,
  statuslineGitDetail,
  statuslineClockSeconds,
  statuslineWorkspaceStyle,
  statuslineCenter,
  statuslineNarrowBelow,
  statuslineNarrowLeft,
  statuslineNarrowCenter,
  statuslineNarrowRight,
  statuslineDensity,
  statuslineSegmentTones,
  statuslineSegmentIcons,
  statuslineFocusMinutes,
  statuslinePosition,
  statuslineSideWidth,
  statuslineForeground,
  statuslineBackground,
  statuslineSegmentFills,
  statuslineGap,
  statuslineSeparatorStyle,
  statuslineModelFormat,
  statuslineProviderIcon,
] as const;

export interface StatuslineStyleConfig {
  readonly center: readonly string[];
  readonly narrowBelow: number;
  readonly narrowLeft: readonly string[];
  readonly narrowCenter: readonly string[];
  readonly narrowRight: readonly string[];
  readonly density: "compact" | "comfortable" | "spacious";
  readonly segmentTones: Readonly<Record<string, string>>;
  readonly segmentIcons: Readonly<Record<string, string>>;
  readonly focusMinutes: number;
  readonly position: "top" | "bottom" | "side";
  readonly sideWidth: number;
  /** A `#rrggbb` text colour for the bar; empty keeps the theme's. */
  readonly foreground: string;
  /** A `#rrggbb` fill for the bar; empty keeps the theme's. */
  readonly background: string;
  readonly segmentFills: Readonly<Record<string, string>>;
  readonly separatorStyle: SeparatorStyle;
  readonly modelFormat: ModelFormat;
  readonly providerIcon: boolean;
  readonly gitBranch: boolean;
  readonly gitDetail: (typeof GIT_DETAILS)[number];
  readonly clockSeconds: boolean;
  readonly workspaceStyle: (typeof WORKSPACE_STYLES)[number];
}

export const segmentList = (value: string): readonly string[] =>
  value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

const map = (value: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    segmentList(value).map((pair) => {
      const at = pair.indexOf("=");
      return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
    }),
  );

export function statuslineStyleConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): StatuslineStyleConfig {
  return {
    center: segmentList(get(statuslineCenter)),
    narrowBelow: get(statuslineNarrowBelow),
    narrowLeft: segmentList(get(statuslineNarrowLeft)),
    narrowCenter: segmentList(get(statuslineNarrowCenter)),
    narrowRight: segmentList(get(statuslineNarrowRight)),
    density: get(statuslineDensity),
    segmentTones: map(get(statuslineSegmentTones)),
    segmentIcons: map(get(statuslineSegmentIcons)),
    focusMinutes: get(statuslineFocusMinutes),
    position: get(statuslinePosition),
    sideWidth: get(statuslineSideWidth),
    foreground: get(statuslineForeground),
    background: get(statuslineBackground),
    segmentFills: map(get(statuslineSegmentFills)),
    separatorStyle: get(statuslineSeparatorStyle),
    modelFormat: get(statuslineModelFormat),
    providerIcon: get(statuslineProviderIcon),
    gitBranch: get(statuslineGitBranch),
    gitDetail: get(statuslineGitDetail),
    clockSeconds: get(statuslineClockSeconds),
    workspaceStyle: get(statuslineWorkspaceStyle),
  };
}
