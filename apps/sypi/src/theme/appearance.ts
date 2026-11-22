import type { AppearanceConfig } from "../config/domains/appearance.ts";
import type { SypiConfig } from "../config/schema.ts";
import { ensureContrast, flatten } from "./color.ts";
import type { ColorRole, Theme } from "./tokens.ts";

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

/** Subtrees that hold paths, ids and the replacement table itself, not text to draw. */
const KEEP = new Set(["theme", "actions", "appearance"]);

function asciiValue(value: unknown, mode: AppearanceConfig): unknown {
  if (typeof value === "string") return asciify(value, mode);
  if (Array.isArray(value)) return value.map((item) => asciiValue(item, mode));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, asciiValue(item, mode)]),
    );
  }
  return value;
}

/** The theme with each icon in ASCII. */
export function asciiTheme(theme: Theme, mode: AppearanceConfig): Theme {
  return { ...theme, icons: asciiValue(theme.icons, mode) as Theme["icons"] };
}

/** The settings views read, every drawn string in ASCII. */
export function asciiConfig(config: SypiConfig): SypiConfig {
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => [
      key,
      KEEP.has(key) ? value : asciiValue(value, config.appearance),
    ]),
  ) as unknown as SypiConfig;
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

/** The theme and settings as the appearance modes shape them. */
export function applyAppearance(
  theme: Theme,
  config: SypiConfig,
): { readonly theme: Theme; readonly config: SypiConfig } {
  const mode = config.appearance;
  const colored = mode.highContrast ? highContrastTheme(theme, mode.contrastRatio) : theme;
  return mode.ascii
    ? { theme: asciiTheme(colored, mode), config: asciiConfig(config) }
    : { theme: colored, config };
}
