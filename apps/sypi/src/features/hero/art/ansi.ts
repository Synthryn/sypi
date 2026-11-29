import { toHex } from "../../../theme/color.ts";
import type { Indexed } from "./png.ts";
import type { Run } from "./braille.ts";

/** One terminal cell of an art file: its character and truecolor foreground, when it has one. */
export interface Cell {
  readonly char: string;
  readonly color: string | undefined;
}

const CSI = "\u001b[";

/**
 * Reads art written as text with truecolor SGR sequences (`38;2;r;g;b` sets the colour, `0` and `39`
 * clear it); every other sequence is ignored. The rows come out as long as their text.
 */
export function parseAnsi(text: string): Cell[][] {
  return text
    .replace(/\r/gu, "")
    .split("\n")
    .filter((line, at, lines) => at < lines.length - 1 || line !== "")
    .map((line) => {
      let color: string | undefined;
      const cells: Cell[] = [];
      const take = (plain: string): void => {
        for (const char of plain) cells.push({ char, color });
      };
      const [first = "", ...sequences] = line.split(CSI);
      take(first);
      for (const part of sequences) {
        const end = part.search(/[A-Za-z]/u);
        if (end < 0) continue;
        if (part[end] === "m") {
          const codes = part.slice(0, end).split(";").map(Number);
          if (codes[0] === 38 && codes[1] === 2)
            color = toHex({ r: codes[2] ?? 0, g: codes[3] ?? 0, b: codes[4] ?? 0 });
          else if (end === 0 || codes[0] === 0 || codes[0] === 39) color = undefined;
        }
        take(part.slice(end + 1));
      }
      return cells;
    });
}

/** Cells as coloured runs, the form the view draws. */
export function toRuns(rows: readonly (readonly Cell[])[]): Run[][] {
  return rows.map((cells) => {
    const runs: Run[] = [];
    for (const { char, color } of cells) {
      const last = runs.at(-1);
      if (last !== undefined && last.color === color)
        runs[runs.length - 1] = { text: last.text + char, color };
      else runs.push({ text: char, color });
    }
    return runs;
  });
}

/** The braille bits of U+2800..U+28FF by (column, row) of the dot. */
const BIT = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
] as const;

/**
 * Braille art as a dot picture (2 x 4 pixels a cell): a raised dot is a pixel of its cell's colour,
 * the rest is transparent (palette entry 0), so the art can be scaled to any size.
 */
export function dotsOf(rows: readonly (readonly Cell[])[]): Indexed {
  const columns = Math.max(0, ...rows.map((cells) => cells.length));
  const width = columns * 2;
  const height = rows.length * 4;
  const colours = new Map<string, number>();
  const entries: number[] = [0, 0, 0, 0];
  const pixels = new Uint8Array(width * height);
  rows.forEach((cells, row) => {
    cells.forEach(({ char, color }, column) => {
      const bits = (char.codePointAt(0) ?? 0) - 0x2800;
      if (bits <= 0 || bits > 255) return;
      const key = color ?? "#ffffff";
      let index = colours.get(key);
      if (index === undefined) {
        index = colours.size + 1;
        colours.set(key, index);
        const value = Number.parseInt(key.slice(1), 16);
        entries.push((value >> 16) & 255, (value >> 8) & 255, value & 255, 255);
      }
      for (let x = 0; x < 2; x++)
        for (let y = 0; y < 4; y++)
          if ((bits & (BIT[x]?.[y] ?? 0)) !== 0 && colours.size < 256)
            pixels[(row * 4 + y) * width + column * 2 + x] = index;
    });
  });
  return { width, height, palette: Uint8Array.from(entries), pixels };
}
