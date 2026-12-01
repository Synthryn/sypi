let segmenter: Intl.Segmenter | undefined;

// Text made only of these ranges has one grapheme per UTF-16 unit: no combining marks, joiners,
// variation selectors, line breaks, surrogates or scripts with clusters. Constructing a segmenter
// loads ICU data (~10 ms), which would otherwise land on the first frame.
const ONE_PER_UNIT = /^[\u0020-\u007e\u00a0-\u02ff\u2010-\u20cf\u2100-\u2bff]*$/u;

/** `text` cut to at most `cells` graphemes, ending in an ellipsis when it was cut. */
export function clip(text: string, cells: number): string {
  const all = graphemes(text);
  return all.length <= cells ? text : `${all.slice(0, Math.max(0, cells - 1)).join("")}\u2026`;
}

/** User-perceived characters: an emoji with modifiers or a letter with combining marks is one. */
export function graphemes(text: string): string[] {
  if (ONE_PER_UNIT.test(text)) return text.split("");
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (part) => part.segment);
}
