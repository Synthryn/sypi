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

export const TONES = ["neutral", "info", "success", "warning", "danger", "accent"] as const;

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

export const statuslineCenter = ids(
  "center",
  "Segments in the centre group, in order, drawn between the left and right groups.",
  "Centre segments",
);
export const statuslineNarrowBelow = intSetting({
  id: "statusline.narrowBelow",
  default: 60,
  min: 10,
  max: 400,
  description:
    "Below this many columns (a phone) the narrow lists below replace the left, centre and right lists, when any of them is set.",
  ui: ui("Narrow below"),
});
export const statuslineNarrowLeft = ids(
  "narrowLeft",
  "Left group on a narrow terminal. The three narrow lists are all empty to keep the wide layout.",
  "Narrow: left",
);
export const statuslineNarrowCenter = ids(
  "narrowCenter",
  "Centre group on a narrow terminal.",
  "Narrow: centre",
);
export const statuslineNarrowRight = ids(
  "narrowRight",
  "Right group on a narrow terminal.",
  "Narrow: right",
);
export const statuslineDensity = choiceSetting({
  id: "statusline.density",
  default: "comfortable",
  options: ["compact", "comfortable", "spacious"] as const,
  description: "Cells of padding at each end of the bar: 1, 2 or 3.",
  ui: ui("Density"),
});
export const statuslineSegmentTones = textSetting({
  id: "statusline.segmentTones",
  default: "",
  empty: true,
  pattern: pairs(`(${TONES.join("|")})`),
  expect: `id=tone pairs, tone one of ${TONES.join(", ")} (e.g. model=accent,run=info)`,
  description:
    "Colour of a segment, as `id=tone` pairs. Tones are neutral, info, success, warning, danger and accent; a pair wins over the colour a segment asks for.",
  ui: ui("Segment colours"),
});
export const statuslineSegmentIcons = textSetting({
  id: "statusline.segmentIcons",
  default: "",
  empty: true,
  pattern: pairs("[^,=\\s]+"),
  expect: "id=glyph pairs (e.g. model=✦,workspace=▸)",
  description: "A glyph drawn before a segment's text, as `id=glyph` pairs.",
  ui: ui("Segment icons"),
});
export const statuslineClock24h = boolSetting({
  id: "statusline.clock24h",
  default: true,
  description: "The clock segment shows 24-hour time instead of 12-hour time with AM/PM.",
  ui: ui("24-hour clock"),
});
export const statuslineFocusMinutes = intSetting({
  id: "statusline.focusMinutes",
  default: 25,
  min: 1,
  max: 180,
  description: "Length of a focus session started without a number of minutes.",
  ui: ui("Focus minutes"),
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
  };
}
