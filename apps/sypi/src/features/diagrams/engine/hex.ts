// Colour types and maths with no client imports: other bundles (plugin pictures) draw with this canvas.

/** An opaque colour as 0-255 channels. */
export type Rgb = readonly [number, number, number];

/** The colours a diagram is drawn with, named after the client's theme roles. */
export interface Palette {
  readonly scheme: "dark" | "light";
  readonly canvas: string;
  readonly surface: string;
  readonly raised: string;
  readonly ink: string;
  readonly subtle: string;
  readonly border: string;
  readonly accent: string;
}

export function parseHex(value: string): { rgb: Rgb; alpha: number } {
  const n = (at: number) => Number.parseInt(value.slice(at, at + 2), 16);
  return { rgb: [n(1), n(3), n(5)], alpha: value.length >= 9 ? n(7) / 255 : 1 };
}

const hex = (channel: number) => Math.round(channel).toString(16).padStart(2, "0");
export const toHex = (rgb: Rgb) => `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}`;

/** `top` over the opaque `under`, as an opaque colour. */
export function blend(top: string, under: string): string {
  const a = parseHex(top);
  const b = parseHex(under).rgb;
  const mix = (i: 0 | 1 | 2) => a.rgb[i] * a.alpha + b[i] * (1 - a.alpha);
  return toHex([mix(0), mix(1), mix(2)]);
}
