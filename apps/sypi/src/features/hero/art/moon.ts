import type { Indexed } from "./png.ts";
import { classify } from "./tint.ts";

/** The sun's disc in pixels. */
export interface Disc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

/** The crescent: the disc less a circle of this share of its radius, set this far right and up. */
const BITE = { radius: 1, right: 0.35, up: 0.1 } as const;

const median = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0;

const crescents = new WeakMap<Indexed, Indexed>();

/**
 * The disc of the sun-coloured pixels. Strays of the same hue elsewhere (a bird, a stroke) are left
 * out by keeping only what lies near the middle of the bulk; the top and the sides are never hidden
 * by the peaks, so the circle is read from them (the bottom may be).
 */
export function findDisc(picture: Indexed): Disc | undefined {
  const sun = new Uint8Array(picture.palette.length / 4);
  for (let at = 0; at < sun.length; at++)
    sun[at] =
      classify(picture.palette, at).role === "sun" && (picture.palette[at * 4 + 3] ?? 0) > 0
        ? 1
        : 0;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let at = 0; at < picture.pixels.length; at++) {
    if (sun[picture.pixels[at] ?? 0] === 0) continue;
    xs.push(at % picture.width);
    ys.push(Math.floor(at / picture.width));
  }
  if (xs.length === 0) return undefined;
  const mx = median(xs);
  const my = median(ys);
  const near = Math.sqrt(xs.length / Math.PI) * 1.3;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i] ?? 0;
    const y = ys[i] ?? 0;
    if (Math.hypot(x - mx, y - my) > near) continue;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
  }
  const r = (maxX - minX + 1) / 2;
  return { x: (minX + maxX) / 2 + 0.5, y: minY + r, r };
}

/**
 * The drawing with its sun turned into a crescent: the sun pixels inside a circle set up and to the
 * right of the disc are made transparent (an entry is added to the palette when there is none).
 * The same picture comes back for a drawing without a sun.
 */
export function crescent(picture: Indexed): Indexed {
  const known = crescents.get(picture);
  if (known !== undefined) return known;
  const disc = findDisc(picture);
  if (disc === undefined) return picture;
  const entries = picture.palette.length / 4;
  let clear = -1;
  for (let at = 0; at < entries && clear < 0; at++)
    if (picture.palette[at * 4 + 3] === 0) clear = at;
  let palette = picture.palette;
  if (clear < 0) {
    if (entries >= 256) return picture;
    clear = entries;
    palette = new Uint8Array(picture.palette.length + 4);
    palette.set(picture.palette);
  }
  const cx = disc.x + BITE.right * disc.r;
  const cy = disc.y - BITE.up * disc.r;
  const reach = BITE.radius * disc.r;
  const pixels = new Uint8Array(picture.pixels);
  for (let at = 0; at < pixels.length; at++) {
    const x = (at % picture.width) + 0.5;
    const y = Math.floor(at / picture.width) + 0.5;
    if (Math.hypot(x - cx, y - cy) > reach) continue;
    const role = classify(picture.palette, pixels[at] ?? 0).role;
    // The disc's stipple has darker specks (read as pencil); they go with it, above the peaks.
    const speck =
      role === "line" &&
      Math.hypot(x - disc.x, y - disc.y) <= disc.r * 1.15 &&
      y < disc.y + disc.r * 0.5;
    if (role === "sun" || speck) pixels[at] = clear;
  }
  const out = { ...picture, palette, pixels };
  crescents.set(picture, out);
  return out;
}
