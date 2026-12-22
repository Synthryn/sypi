import { mix, parseHex, toHex } from "../../../theme/color.ts";
import type { Theme } from "../../../theme/tokens.ts";
import type { Indexed } from "./png.ts";

/** What a palette entry of the drawing is: the sun, a pencil line, or the paper-white body of the peaks. */
export type Role = "sun" | "line" | "fill";

export type Tint = "theme" | "original" | "mono";

/** The red, green and blue of entry `at` of an rgba `palette`. */
export const rgbOf = (palette: Uint8Array, at: number): readonly [number, number, number] => [
  palette[at * 4] ?? 0,
  palette[at * 4 + 1] ?? 0,
  palette[at * 4 + 2] ?? 0,
];

/** Entry `at` of `palette`: its role and lightness (0 dark, 1 white). */
export function classify(palette: Uint8Array, at: number): { role: Role; light: number } {
  return classifyRgb(...rgbOf(palette, at));
}

function classifyRgb(r: number, g: number, b: number): { role: Role; light: number } {
  const high = Math.max(r, g, b);
  const saturation = high === 0 ? 0 : (high - Math.min(r, g, b)) / high;
  const light = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  if (saturation > 0.3 && r > b) return { role: "sun", light };
  return { role: light > 0.88 ? "fill" : "line", light };
}

/** The colour a drawing entry shows under `tint`: the sun takes the accent, lines the text colours, the body the raised surface. */
export function tinted(
  rgb: readonly [number, number, number],
  role: Role,
  light: number,
  tint: Tint,
  theme: Theme,
): string {
  if (tint === "original") return toHex({ r: rgb[0], g: rgb[1], b: rgb[2] });
  const { colors } = theme;
  if (role === "fill") return colors.raised;
  if (role === "sun") {
    // The stipple on the disc is lighter than the disc: keep it as a lift of the base colour.
    const base = tint === "mono" ? colors.ink : colors.accent;
    return mix("#ffffff", base, Math.min(0.5, Math.max(0, light - 0.45)));
  }
  // Pencil lines: the darker the stroke in the drawing, the stronger it is in the text colours.
  return mix(colors.ink, colors.subtle, Math.min(1, Math.max(0, 1 - light / 0.62)));
}

/**
 * The drawing with its palette recoloured for `theme`, its opacity scaled by `opacity` and, without
 * `fill`, the paper-white body of the peaks left out.
 * Only the palette changes, so the result costs a copy of 96 entries and a re-encode.
 */
export function recolour(
  picture: Indexed,
  tint: Tint,
  theme: Theme,
  options: {
    readonly opacity?: number;
    readonly fill?: boolean;
  } = {},
): Indexed {
  const { opacity = 1, fill = true } = options;
  const palette = new Uint8Array(picture.palette);
  for (let at = 0; at < palette.length / 4; at++) {
    const { role, light } = classify(picture.palette, at);
    const out = parseHex(tinted(rgbOf(picture.palette, at), role, light, tint, theme));
    palette[at * 4] = out.r;
    palette[at * 4 + 1] = out.g;
    palette[at * 4 + 2] = out.b;
    const shown = role === "fill" && !fill ? 0 : opacity;
    palette[at * 4 + 3] = Math.round((picture.palette[at * 4 + 3] ?? 255) * shown);
  }
  return { ...picture, palette };
}

/** The colour one text-art cell of colour `hex` shows under `tint`: its own role, the paper body included. */
export function tintedHex(hex: string, tint: Tint, theme: Theme): string {
  const { r, g, b } = parseHex(hex);
  const { role, light } = classifyRgb(r, g, b);
  return tinted([r, g, b], role, light, tint, theme);
}
