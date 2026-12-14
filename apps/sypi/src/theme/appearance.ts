import type { AppearanceConfig } from "../config/domains/appearance.ts";
import type { SypiConfig } from "../config/schema.ts";
import { ensureContrast, flatten, mix } from "./color.ts";
import { deriveCellColors } from "./derive.ts";
import { applyIconPack } from "./icons/apply.ts";
import { ASCII_ICONS } from "./icons/packs.ts";
import type { ColorRole, ColorScheme, ComponentRadius, Radius, Theme } from "./tokens.ts";

/** Roles that carry text on the canvas and its surfaces. */
const TEXT_ROLES: readonly ColorRole[] = [
  "ink",
  "subtle",
  "accent",
  "focus",
  "success",
  "warning",
  "danger",
  "info",
];

/** Lowest contrast a border keeps against the canvas in high contrast mode. */
const BORDER_RATIO = 3;

/** Zeroed radii applied in ASCII and legacy square modes so every corner stays square. */
export const ZERO_RADIUS: Radius = {
  sm: "0px",
  control: "0px",
  card: "0px",
  dialog: "0px",
  pill: "0px",
};

export const ZERO_COMPONENT_RADIUS: ComponentRadius = {
  button: "0px",
  chip: "0px",
  tooltip: "0px",
  field: "0px",
  row: "0px",
  block: "0px",
  bubble: "0px",
};

/** Built-in ASCII fallbacks for common UI symbols, arrows, status marks and box-drawing glyphs. */
const ASCII_GLYPH_FALLBACKS: Readonly<Record<string, string>> = {
  "\u00b6": "b",
  "\u03a8": "Y",
  "\u03bb": "</>",
  "\u2013": "-",
  "\u2016": "|",
  "\u2018": "'",
  "\u2019": "'",
  "\u2022": "*",
  "\u2047": "q",
  "\u2190": "<",
  "\u2192": ">",
  "\u2193": "v",
  "\u2194": "<->",
  "\u2195": "v",
  "\u2197": ">",
  "\u21af": "!",
  "\u21b5": "Enter",
  "\u21b6": "<",
  "\u21b7": ">",
  "\u21ba": "h",
  "\u21bb": "r",
  "\u21c4": "~",
  "\u21c9": "R",
  "\u21e9": "s",
  "\u2211": "#",
  "\u2234": "m",
  "\u2261": "=",
  "\u2263": "d",
  "\u2295": "@",
  "\u2298": "x",
  "\u229b": "A",
  "\u229e": "~",
  "\u2301": "~",
  "\u2302": "h",
  "\u2304": "v",
  "\u2317": "#",
  "\u2318": "/",
  "\u231b": "~",
  "\u2325": "Y",
  "\u2328": "k",
  "\u232b": "x",
  "\u23f3": "~",
  "\u23fb": "z",
  "\u24c2": "M",
  "\u2500": "-",
  "\u2501": "#",
  "\u2502": "|",
  "\u250c": "+",
  "\u2510": "+",
  "\u2514": "+",
  "\u2518": "+",
  "\u251c": "+",
  "\u2524": "+",
  "\u252c": "+",
  "\u2534": "+",
  "\u253c": "+",
  "\u2550": "=",
  "\u2551": "|",
  "\u256d": "+",
  "\u256e": "+",
  "\u256f": "+",
  "\u2570": "+",
  "\u2580": "-",
  "\u2584": "-",
  "\u2588": "#",
  "\u258c": "|",
  "\u2590": "|",
  "\u2591": "-",
  "\u25a1": "[ ]",
  "\u25a2": "#",
  "\u25a3": "#",
  "\u25a4": "s",
  "\u25aa": "/",
  "\u25ab": "-",
  "\u25ad": "t",
  "\u25b4": "^",
  "\u25b6": ">",
  "\u25bc": "v",
  "\u25c0": "<",
  "\u25c1": "<",
  "\u25c8": "#",
  "\u25c9": "@",
  "\u25cc": "o",
  "\u25cd": "@",
  "\u25ce": "m",
  "\u25e2": ">",
  "\u25e9": "i",
  "\u25ea": "[-]",
  "\u25eb": "|",
  "\u25f4": "o",
  "\u2601": "~",
  "\u2605": "G",
  "\u2610": "[ ]",
  "\u2611": "[x]",
  "\u2623": "b",
  "\u262f": "z",
  "\u266b": "m",
  "\u2691": "!",
  "\u2697": "t",
  "\u26a0": "!",
  "\u26e8": "#",
  "\u2708": "^",
  "\u2709": "@",
  "\u270e": "e",
  "\u2712": "n",
  "\u2714": "+",
  "\u2718": "x",
  "\u271a": "+",
  "\u2726": "A",
  "\u2735": "A",
  "\u273a": "O",
  "\u2750": "/",
  "\u275d": '"',
  "\u29c9": "c",
};

const isPureAscii = (text: string): boolean => /^\p{ASCII}*$/u.test(text);

/** `text` with every non-ASCII character replaced through the map, built-in UI fallbacks, else the fallback. */
export function asciify(text: string, mode: AppearanceConfig): string {
  let out = "";
  for (const ch of text) {
    out +=
      (ch.codePointAt(0) ?? 0) < 128
        ? ch
        : (mode.asciiMap[ch] ?? ASCII_GLYPH_FALLBACKS[ch] ?? mode.asciiFallback);
  }
  return out;
}

/** `value` with every string in it through `asciify`; the shape is the one that came in. */
function asciiValue<T>(value: T, mode: AppearanceConfig): T {
  if (typeof value === "string") return asciify(value, mode) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => asciiValue(item, mode)) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, asciiValue(item, mode)]),
    ) as T;
  }
  return value;
}

/** The theme with every radius zeroed so corners render square. */
export function squareTheme(theme: Theme): Theme {
  return {
    ...theme,
    radius: ZERO_RADIUS,
    componentRadius: ZERO_COMPONENT_RADIUS,
  };
}

/** The theme in ASCII mode: square corners, opaque hairline border, and curated ASCII icons with no `?` fallbacks. */
export function asciiTheme(theme: Theme, mode: AppearanceConfig): Theme {
  const icons = Object.fromEntries(
    Object.entries(theme.icons).map(([id, glyph]) => {
      if (isPureAscii(glyph) && glyph !== "?") return [id, glyph];
      return [id, ASCII_ICONS[id] ?? asciify(glyph, mode)];
    }),
  ) as Theme["icons"];
  return {
    ...squareTheme(theme),
    colors: { ...theme.colors, border: theme.colors.borderSolid },
    icons,
  };
}

/** The settings views read, every drawn string in ASCII; `theme`, `actions` and `appearance` hold paths, ids and the replacement table itself, so they stay as they are. */
export function asciiConfig(config: SypiConfig): SypiConfig {
  const { theme, actions, appearance, ...drawn } = config;
  return { theme, actions, appearance, ...asciiValue(drawn, appearance) };
}

/** Text roles pushed to `ratio` against every surface; the on-accent text keeps `ratio` over the accent. */
export function highContrastTheme(theme: Theme, ratio: number): Theme {
  const { canvas, surface, raised } = theme.colors;
  const grounds = [canvas, surface, raised].map((color) => flatten(color, canvas));
  const colors: Record<ColorRole, string> = { ...theme.colors };
  for (const role of TEXT_ROLES) {
    colors[role] = ensureContrast(flatten(theme.colors[role], canvas), grounds, ratio);
  }
  colors.ink = theme.scheme === "dark" ? "#ffffff" : "#000000";
  colors.onAccent = ensureContrast(flatten(theme.colors.onAccent, canvas), [colors.accent], ratio);
  colors.border = ensureContrast(flatten(theme.colors.border, canvas), [canvas], BORDER_RATIO);
  Object.assign(colors, deriveCellColors(colors));
  return { ...theme, colors };
}

type Status = "success" | "warning" | "danger" | "info";
type Palette = Readonly<Record<ColorScheme, Readonly<Record<Status, string>>>>;

/** Status hues per kind of colour vision: the pairs that collapse for it are moved apart in hue and lightness. */
const COLOR_VISION: Readonly<Record<Exclude<AppearanceConfig["colorVision"], "off">, Palette>> = {
  deuteranopia: {
    dark: { success: "#56b4e9", warning: "#f0e442", danger: "#ff6b3d", info: "#b8b8c8" },
    light: { success: "#005a9e", warning: "#947b00", danger: "#8a0f33", info: "#6a6a6a" },
  },
  protanopia: {
    dark: { success: "#56b4e9", warning: "#f0e442", danger: "#ff7a3d", info: "#b8b8c8" },
    light: { success: "#005a9e", warning: "#947b00", danger: "#8a0f33", info: "#6a6a6a" },
  },
  tritanopia: {
    dark: { success: "#3fb950", warning: "#ffb000", danger: "#ff5a6a", info: "#c792ea" },
    light: { success: "#1a7f37", warning: "#a35a00", danger: "#c4262e", info: "#7b3fb0" },
  },
};

/** The theme with its status colours (and their tinted chips) moved to hues the given colour vision tells apart. */
export function colorVisionTheme(theme: Theme, vision: keyof typeof COLOR_VISION): Theme {
  const { canvas, surface } = theme.colors;
  const grounds = [canvas, surface].map((color) => flatten(color, canvas));
  const colors: Record<ColorRole, string> = { ...theme.colors };
  for (const [role, hue] of Object.entries(COLOR_VISION[vision][theme.scheme]) as [
    Status,
    string,
  ][]) {
    const soft = mix(hue, flatten(surface, canvas), 0.14);
    colors[role] = ensureContrast(hue, [...grounds, soft], 3);
    colors[`${role}Soft`] = soft;
  }
  Object.assign(colors, deriveCellColors(colors));
  return { ...theme, colors };
}

/** The theme and settings as the appearance modes shape them. */
export function applyAppearance(
  theme: Theme,
  config: SypiConfig,
): { readonly theme: Theme; readonly config: SypiConfig } {
  const mode = config.appearance;
  const seen = mode.colorVision === "off" ? theme : colorVisionTheme(theme, mode.colorVision);
  const colored = mode.highContrast ? highContrastTheme(seen, mode.contrastRatio) : seen;
  if (!mode.ascii) return { theme: colored, config };
  const iconed = applyIconPack(colored, config, []);
  return { theme: asciiTheme(iconed.theme, mode), config: asciiConfig(iconed.config) };
}
