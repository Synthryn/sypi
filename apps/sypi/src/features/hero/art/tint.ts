import { mix, parseHex, toHex } from "../../../theme/color.ts";
import type { Theme } from "../../../theme/tokens.ts";
import type { Indexed } from "./png.ts";

/** What a palette entry of the drawing is: the sun, a pencil line, or the paper-white body of the peaks. */
export type Role = "sun" | "line" | "fill";

export type Tint = "theme" | "original" | "mono";

/** Entry `at` of `palette`: its role and lightness (0 dark, 1 white). */
export function classify(palette: Uint8Array, at: number): { role: Role; light: number } {
  const r = palette[at * 4] ?? 0;
  const g = palette[at * 4 + 1] ?? 0;
  const b = palette[at * 4 + 2] ?? 0;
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
  sky: "sun" | "moon" = "sun",
): string {
  if (tint === "original" && !(sky === "moon" && role === "sun"))
    return toHex({ r: rgb[0], g: rgb[1], b: rgb[2] });
  const { colors } = theme;
  if (role === "fill") return colors.raised;
  if (role === "sun") {
    // The stipple on the disc is lighter than the disc: keep it as a lift of the base colour.
    // The moon is pale, never the accent: the text colour with a breath of the info hue.
    const base =
      tint === "mono"
        ? colors.ink
        : sky === "moon"
          ? tint === "original"
            ? "#dcdfe8"
            : mix(colors.ink, colors.info, 0.9)
          : colors.accent;
    return mix("#ffffff", base, Math.min(0.5, Math.max(0, light - 0.45)));
  }
  // Pencil lines: the darker the stroke in the drawing, the stronger it is in the text colours.
  return mix(colors.ink, colors.subtle, Math.min(1, Math.max(0, 1 - light / 0.62)));
}

/**
 * The drawing with its palette recoloured for `theme`, its opacity scaled by `opacity` and, without
 * `fill`, the paper-white body of the peaks left out.
 * With `sky` moon the sun's colour is the moon's.
 * Only the palette changes, so the result costs a copy of 96 entries and a re-encode.
 */
export function recolour(
  picture: Indexed,
  tint: Tint,
  theme: Theme,
  options: {
    readonly opacity?: number;
    readonly fill?: boolean;
    readonly sky?: "sun" | "moon";
  } = {},
): Indexed {
  const { opacity = 1, fill = true, sky = "sun" } = options;
  const palette = new Uint8Array(picture.palette);
  for (let at = 0; at < palette.length / 4; at++) {
    const { role, light } = classify(picture.palette, at);
    const rgb = [
      picture.palette[at * 4] ?? 0,
      picture.palette[at * 4 + 1] ?? 0,
      picture.palette[at * 4 + 2] ?? 0,
    ] as const;
    const out = parseHex(tinted(rgb, role, light, tint, theme, sky));
    palette[at * 4] = out.r;
    palette[at * 4 + 1] = out.g;
    palette[at * 4 + 2] = out.b;
    const shown = role === "fill" && !fill ? 0 : opacity;
    palette[at * 4 + 3] = Math.round((picture.palette[at * 4 + 3] ?? 255) * shown);
  }
  return { ...picture, palette };
}
