import { parseHex, toHex } from "../../../theme/color.ts";
import type { Theme } from "../../../theme/tokens.ts";
import type { Indexed } from "./png.ts";
import { classify, rgbOf, tinted, type Tint } from "./tint.ts";

/** A stretch of one row in one colour (`undefined`: the default text colour). */
export interface Run {
  readonly text: string;
  readonly color: string | undefined;
}

/** The braille bits of U+2800..U+28FF by (column, row) of the dot. */
export const DOT_BITS = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
] as const;

/** Appends `text` to the row, joined to the last run when the colour is the same. */
export function pushRun(runs: Run[], text: string, color: string | undefined): void {
  const last = runs.at(-1);
  if (last !== undefined && last.color === color)
    runs[runs.length - 1] = { text: last.text + text, color };
  else runs.push({ text, color });
}

export interface BrailleOptions {
  readonly columns: number;
  readonly rows: number;
  readonly tint: Tint;
  readonly theme: Theme;
  /** Share of a dot's patch (0-1) the drawing must cover before the dot is raised. */
  readonly threshold: number;
}

/**
 * The drawing as braille cells, `columns` x `rows`, scaled to any size: each dot looks at the patch
 * of pixels it stands for and is raised when enough of it is covered (transparent pixels cover
 * nothing; the terminal background shows through). A cell takes the average colour of its raised dots.
 */
export function toBraille(picture: Indexed, options: BrailleOptions): Run[][] {
  const { columns, rows, tint, theme, threshold } = options;
  const dotsX = columns * 2;
  const dotsY = rows * 4;
  const entries = picture.palette.length / 4;
  const weight = new Float32Array(entries);
  const colour = new Uint8Array(entries * 3);
  for (let at = 0; at < entries; at++) {
    const { role, light } = classify(picture.palette, at);
    weight[at] = (picture.palette[at * 4 + 3] ?? 0) / 255;
    // Lit dots are never the paper body, however pale the colour.
    const hex = tinted(
      rgbOf(picture.palette, at),
      role === "fill" ? "line" : role,
      light,
      tint,
      theme,
    );
    const { r, g, b } = parseHex(hex);
    colour.set([r, g, b], at * 3);
  }
  const area = new Float32Array(dotsX * dotsY);
  const cover = new Float32Array(dotsX * dotsY);
  const sum = new Float32Array(dotsX * dotsY * 3);
  for (let y = 0; y < picture.height; y++) {
    const dy = Math.min(dotsY - 1, Math.floor((y * dotsY) / picture.height));
    for (let x = 0; x < picture.width; x++) {
      const dot = dy * dotsX + Math.min(dotsX - 1, Math.floor((x * dotsX) / picture.width));
      const index = picture.pixels[y * picture.width + x] ?? 0;
      const w = weight[index] ?? 0;
      area[dot] = (area[dot] ?? 0) + 1;
      if (w === 0) continue;
      cover[dot] = (cover[dot] ?? 0) + w;
      for (let c = 0; c < 3; c++) {
        sum[dot * 3 + c] = (sum[dot * 3 + c] ?? 0) + w * (colour[index * 3 + c] ?? 0);
      }
    }
  }
  const lines: Run[][] = [];
  for (let row = 0; row < rows; row++) {
    const runs: Run[] = [];
    for (let column = 0; column < columns; column++) {
      let bits = 0;
      let weighted = 0;
      const total = [0, 0, 0];
      for (let dx = 0; dx < 2; dx++) {
        for (let dy = 0; dy < 4; dy++) {
          const dot = (row * 4 + dy) * dotsX + column * 2 + dx;
          const share = (cover[dot] ?? 0) / Math.max(1, area[dot] ?? 1);
          if (share < threshold) continue;
          bits |= DOT_BITS[dx]?.[dy] ?? 0;
          weighted += cover[dot] ?? 0;
          for (let c = 0; c < 3; c++) total[c] = (total[c] ?? 0) + (sum[dot * 3 + c] ?? 0);
        }
      }
      // An empty cell is the blank braille: same face and advance as its neighbours, unlike a space.
      const text = String.fromCodePoint(0x2800 + bits);
      const color =
        bits === 0
          ? undefined
          : toHex({
              r: (total[0] ?? 0) / weighted,
              g: (total[1] ?? 0) / weighted,
              b: (total[2] ?? 0) / weighted,
            });
      pushRun(runs, text, color);
    }
    lines.push(runs);
  }
  return lines;
}

/** The `count` cells of each row from cell `from`, runs cut at the edges (the picture cropped, not scaled). */
export function cropRuns(lines: readonly (readonly Run[])[], from: number, count: number): Run[][] {
  return lines.map((runs) => {
    const kept: Run[] = [];
    let at = 0;
    for (const { text, color } of runs) {
      const cells = Array.from(text);
      const part = cells.slice(Math.max(0, from - at), Math.max(0, from + count - at)).join("");
      if (part !== "") kept.push({ text: part, color });
      at += cells.length;
    }
    return kept;
  });
}
