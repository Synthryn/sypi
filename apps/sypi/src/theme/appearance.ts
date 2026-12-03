import type { AppearanceConfig } from "../config/domains/appearance.ts";
import type { SypiConfig } from "../config/schema.ts";
import { ensureContrast, flatten, mix } from "./color.ts";
import type { ColorRole, ColorScheme, Theme } from "./tokens.ts";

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

/** `text` with every non-ASCII character replaced through the map, else the fallback. */
export function asciify(text: string, mode: AppearanceConfig): string {
  let out = "";
  for (const ch of text) {
    out += (ch.codePointAt(0) ?? 0) < 128 ? ch : (mode.asciiMap[ch] ?? mode.asciiFallback);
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

/** The theme with each icon in ASCII. */
export function asciiTheme(theme: Theme, mode: AppearanceConfig): Theme {
  return { ...theme, icons: asciiValue(theme.icons, mode) };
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
  return mode.ascii
    ? { theme: asciiTheme(colored, mode), config: asciiConfig(config) }
    : { theme: colored, config };
}
