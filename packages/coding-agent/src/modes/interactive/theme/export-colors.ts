/**
 * The page, card and info surfaces an HTML export renders on.
 *
 * A theme may state these outright; when it does not they are derived from the
 * colour it already chose for a user message, so an export lands on a surface
 * that belongs to the same theme as everything on it. The derivation lives here
 * rather than in the exporter because the answer is a colour either way, and a
 * component that computed one would be choosing it.
 */
import { spacedRgbToCss } from "./ansi-palette.ts";
import { darkCanvas, getResolvedThemeColors, getThemeExportColors } from "./theme.ts";

export interface ExportSurfaceColors {
  readonly pageBg: string;
  readonly cardBg: string;
  readonly infoBg: string;
}

/**
 * The surface a theme is read against when it names neither an export block nor
 * a user-message colour. Matching the built-in dark theme keeps an unstyled
 * export legible instead of transparent.
 */
const FALLBACK_USER_MESSAGE_BG = darkCanvas;
const FALLBACK_SURFACES: ExportSurfaceColors = {
  pageBg: spacedRgbToCss(21, 18, 31),
  cardBg: spacedRgbToCss(21, 18, 31),
  infoBg: spacedRgbToCss(21, 18, 31),
};

/** Parse a color string to RGB values. Supports hex (#RRGGBB) and rgb(r,g,b) formats. */
function parseColor(color: string): { r: number; g: number; b: number } | undefined {
  const hexMatch = color.match(/^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/);
  if (hexMatch) {
    const [, r, g, b] = hexMatch;
    if (r === undefined || g === undefined || b === undefined) return undefined;
    return {
      r: Number.parseInt(r, 16),
      g: Number.parseInt(g, 16),
      b: Number.parseInt(b, 16),
    };
  }
  const rgbMatch = color.match(/^rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/);
  if (rgbMatch) {
    const [, r, g, b] = rgbMatch;
    if (r === undefined || g === undefined || b === undefined) return undefined;
    return {
      r: Number.parseInt(r, 10),
      g: Number.parseInt(g, 10),
      b: Number.parseInt(b, 10),
    };
  }
  return undefined;
}

/** Convert an 8-bit color channel to linear-light value. */
function toLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Calculate relative luminance of a color (0-1, higher = lighter). */
function getLuminance(r: number, g: number, b: number): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/** Adjust color brightness. Factor > 1 lightens, < 1 darkens. */
function adjustBrightness(color: string, factor: number): string {
  const parsed = parseColor(color);
  if (!parsed) return color;
  const adjust = (c: number) => Math.min(255, Math.max(0, Math.round(c * factor)));
  return spacedRgbToCss(adjust(parsed.r), adjust(parsed.g), adjust(parsed.b));
}

/** Derive export background colors from a base color (e.g., userMessageBg). */
function deriveExportColors(baseColor: string): ExportSurfaceColors {
  const parsed = parseColor(baseColor);
  if (!parsed) return FALLBACK_SURFACES;

  const luminance = getLuminance(parsed.r, parsed.g, parsed.b);
  const isLight = luminance > 0.5;

  if (isLight) {
    return {
      pageBg: adjustBrightness(baseColor, 0.96),
      cardBg: baseColor,
      infoBg: spacedRgbToCss(
        Math.min(255, parsed.r + 10),
        Math.min(255, parsed.g + 5),
        Math.max(0, parsed.b - 20),
      ),
    };
  }
  return {
    pageBg: adjustBrightness(baseColor, 0.7),
    cardBg: adjustBrightness(baseColor, 0.85),
    infoBg: spacedRgbToCss(Math.min(255, parsed.r + 20), Math.min(255, parsed.g + 15), parsed.b),
  };
}

/** The surfaces an export uses: what the theme states, else what it implies. */
export function resolveExportSurfaceColors(themeName?: string): ExportSurfaceColors {
  const colors = getResolvedThemeColors(themeName);
  const stated = getThemeExportColors(themeName);
  const derived = deriveExportColors(colors["userMessageBg"] || FALLBACK_USER_MESSAGE_BG);
  return {
    pageBg: stated.pageBg ?? derived.pageBg,
    cardBg: stated.cardBg ?? derived.cardBg,
    infoBg: stated.infoBg ?? derived.infoBg,
  };
}
