const TRAILING_MARKER = /(?:^|\s)-refine[\t ]*$/u;

/** Remove one exact trailing `-refine` token; embedded and followed markers are ordinary text. */
export function stripRefineMarker(text: string): string | undefined {
  const match = TRAILING_MARKER.exec(text);
  if (match === null) return undefined;
  return text.slice(0, match.index).trimEnd();
}
