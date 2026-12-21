let segmenter: Intl.Segmenter | undefined;

// Text made only of these ranges has one grapheme per UTF-16 unit: no combining marks, joiners,
// variation selectors, line breaks, surrogates or scripts with clusters. Constructing a segmenter
// loads ICU data (~10 ms), which would otherwise land on the first frame.
const ONE_PER_UNIT = /^[\u0020-\u007e\u00a0-\u02ff\u2010-\u20cf\u2100-\u2bff]*$/u;

/** `text` cut to at most `limit` graphemes, ending in an ellipsis when it was cut. */
export function clip(text: string, limit: number): string {
  const all = graphemes(text);
  return all.length <= limit ? text : `${all.slice(0, Math.max(0, limit - 1)).join("")}\u2026`;
}

/** User-perceived characters: an emoji with modifiers or a letter with combining marks is one. */
export function graphemes(text: string): string[] {
  if (ONE_PER_UNIT.test(text)) return text.split("");
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

// East Asian Wide and Fullwidth blocks plus emoji: two terminal cells each.
const WIDE =
  /^[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f900}-\u{1f9ff}\u{20000}-\u{3fffd}]/u;

/** Terminal cells one grapheme takes: 2 for CJK and emoji, 0 for a bare combining mark, else 1. */
export function graphemeCells(grapheme: string): number {
  if (WIDE.test(grapheme)) return 2;
  return /^\p{M}+$/u.test(grapheme) ? 0 : 1;
}

/** Terminal cells `text` takes on one row. */
export function cells(text: string): number {
  let total = 0;
  for (const part of graphemes(text)) total += graphemeCells(part);
  return total;
}
