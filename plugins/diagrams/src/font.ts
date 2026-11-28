import { ADVANCE as ADVANCE_EM, CAP_HEIGHT, OUTLINES } from "./glyphs.ts";

/**
 * Text is measured in "font pixels": one em is 10 of them, so a capital is 7.3 tall and a
 * character 6 wide. Callers scale by their `size` (drawing units per font pixel).
 */
export const EM = 10;
export const ADVANCE = (ADVANCE_EM / 1000) * EM;
export const GLYPH_HEIGHT = (CAP_HEIGHT / 1000) * EM;
export const LINE = 13;

const REPLACEMENTS: Readonly<Record<string, string>> = {
  "\u2192": "->",
  "\u2190": "<-",
  "\u2194": "<->",
  "\u2026": "...",
  "\u2013": "-",
  "\u2014": "-",
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u00d7": "x",
  "\u2022": "*",
  "\t": "  ",
};

/** Text the face can draw: printable ASCII; common typographic characters are mapped, the rest become `?`. */
export function drawable(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += code >= 0x20 && code < 0x7f ? char : (REPLACEMENTS[char] ?? "?");
  }
  return out;
}

/** A glyph drawn at one pixel size: coverage 0-1, with its position relative to the pen on the baseline. */
export interface Bitmap {
  readonly data: Float32Array;
  readonly width: number;
  readonly height: number;
  /** Pixels from the pen to the bitmap's left edge, and from the baseline up to its top edge. */
  readonly left: number;
  readonly top: number;
}

const cache = new Map<string, Bitmap>();

/** `char` filled from its outline at `em` pixels per em, edges anti-aliased by distance. */
export function glyph(char: string, em: number): Bitmap | undefined {
  const index = char.charCodeAt(0) - 0x20;
  const shapes = OUTLINES[index];
  if (!shapes || shapes.length === 0) return undefined;
  const name = `${char}${em.toFixed(2)}`;
  const known = cache.get(name);
  if (known) return known;
  const k = em / 1000;
  let x0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  const edges: number[] = [];
  for (const shape of shapes)
    for (let i = 0; i < shape.length; i += 2) {
      const j = (i + 2) % shape.length;
      const ax = (shape[i] as number) * k;
      const ay = -(shape[i + 1] as number) * k;
      const bx = (shape[j] as number) * k;
      const by = -(shape[j + 1] as number) * k;
      edges.push(ax, ay, bx, by);
      x0 = Math.min(x0, ax);
      x1 = Math.max(x1, ax);
      y0 = Math.min(y0, ay);
      y1 = Math.max(y1, ay);
    }
  const left = Math.floor(x0) - 1;
  const top = Math.floor(y0) - 1;
  const width = Math.ceil(x1) + 1 - left;
  const height = Math.ceil(y1) + 1 - top;
  const data = new Float32Array(width * height);
  for (let py = 0; py < height; py += 1)
    for (let px = 0; px < width; px += 1) {
      const x = left + px + 0.5;
      const y = top + py + 0.5;
      let best = Number.POSITIVE_INFINITY;
      let inside = false;
      for (let e = 0; e < edges.length; e += 4) {
        const ax = edges[e] as number;
        const ay = edges[e + 1] as number;
        const bx = edges[e + 2] as number;
        const by = edges[e + 3] as number;
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(
          0,
          Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)),
        );
        best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
        if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
      const d = inside ? -best : best;
      data[py * width + px] = Math.max(0, Math.min(1, 0.5 - d));
    }
  const bitmap = { data, width, height, left, top: -top };
  if (cache.size > 2000) cache.clear();
  cache.set(name, bitmap);
  return bitmap;
}
