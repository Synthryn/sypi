import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const ID = "[a-z][a-z0-9.-]*";
const IDS = new RegExp(`^(\\s*${ID}\\s*(,\\s*${ID}\\s*)*)?$`, "u");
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
const HEX = "#[0-9a-fA-F]{6}";

const ui = (label: string) => ({ tab: "Appearance", group: "Status line", label });
const ids = (key: string, description: string, label: string) =>
  textSetting({
    id: `statusline.${key}`,
    default: "",
    empty: true,
    pattern: IDS,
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
const statuslineClock24h = boolSetting({
  id: "statusline.clock24h",
  default: true,
  description: "The clock segment shows 24-hour time instead of 12-hour time with AM/PM.",
  ui: ui("24-hour clock"),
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

export const STATUSLINE_STYLE_SETTINGS = [
  statuslineCenter,
  statuslineNarrowBelow,
  statuslineNarrowLeft,
  statuslineNarrowCenter,
  statuslineNarrowRight,
  statuslineDensity,
  statuslineSegmentTones,
  statuslineSegmentIcons,
  statuslineClock24h,
  statuslineFocusMinutes,
  statuslinePosition,
  statuslineSideWidth,
  statuslineForeground,
  statuslineBackground,
  statuslineSegmentFills,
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
  readonly clock24h: boolean;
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
}

const list = (value: string): readonly string[] =>
  value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

const map = (value: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    list(value).map((pair) => {
      const at = pair.indexOf("=");
      return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
    }),
  );

export function statuslineStyleConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): StatuslineStyleConfig {
  return {
    center: list(get(statuslineCenter)),
    narrowBelow: get(statuslineNarrowBelow),
    narrowLeft: list(get(statuslineNarrowLeft)),
    narrowCenter: list(get(statuslineNarrowCenter)),
    narrowRight: list(get(statuslineNarrowRight)),
    density: get(statuslineDensity),
    segmentTones: map(get(statuslineSegmentTones)),
    segmentIcons: map(get(statuslineSegmentIcons)),
    clock24h: get(statuslineClock24h),
    focusMinutes: get(statuslineFocusMinutes),
    position: get(statuslinePosition),
    sideWidth: get(statuslineSideWidth),
    foreground: get(statuslineForeground),
    background: get(statuslineBackground),
    segmentFills: map(get(statuslineSegmentFills)),
    separatorStyle: get(statuslineSeparatorStyle),
    modelFormat: get(statuslineModelFormat),
    providerIcon: get(statuslineProviderIcon),
  };
}
