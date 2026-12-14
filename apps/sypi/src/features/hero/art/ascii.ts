import type { Indexed } from "./png.ts";
import { toBraille, type BrailleOptions, type Run } from "./braille.ts";

/** ASCII density ramp indexed by raised braille dot count (0..8). */
const ASCII_DENSITY = " ..::**###";

/** Maps a single character (braille or otherwise) to a pure 7-bit ASCII density glyph. */
export function asciiGlyph(ch: string): string {
  const code = ch.codePointAt(0);
  if (code === undefined) return " ";
  const offset = code - 0x2800;
  if (offset < 0 || offset > 0xff) {
    return code < 0x80 ? ch : " ";
  }
  let bits = 0;
  for (let v = offset; v !== 0; v &= v - 1) bits += 1;
  return ASCII_DENSITY[bits] ?? "#";
}

/** Converts braille runs into pure ASCII runs preserving per-run theme tint colours. */
export function asciiRuns(lines: readonly (readonly Run[])[]): Run[][] {
  return lines.map((runs) =>
    runs.map(({ text, color }) => {
      let out = "";
      for (const ch of text) out += asciiGlyph(ch);
      return { text: out, color };
    }),
  );
}

/** Renders the summit artwork as pure ASCII density cells tinted for the active theme. */
export function toAscii(picture: Indexed, options: BrailleOptions): Run[][] {
  return asciiRuns(toBraille(picture, options));
}
