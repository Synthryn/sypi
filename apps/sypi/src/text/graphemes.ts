const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** User-perceived characters: an emoji with modifiers or a letter with combining marks is one. */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}
