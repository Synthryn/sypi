// Card surfaces draw a border glyph on every wrapped row. Assertions about wrapped copy read the
// text as flowing prose: border glyphs are chrome, not content.
const BOX_DRAWING = /[\u2500-\u257f]/gu;

/** Captured screen text with card chrome removed and whitespace collapsed to single spaces. */
export function flowText(captured: string): string {
  return captured.replace(BOX_DRAWING, " ").replace(/\s+/gu, " ");
}

/** Captured screen text with card chrome and all whitespace removed. */
export function packedText(captured: string): string {
  return captured.replace(BOX_DRAWING, "").replace(/\s/gu, "");
}
