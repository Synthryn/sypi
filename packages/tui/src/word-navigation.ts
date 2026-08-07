import { getWordSegmenter, isWhitespaceChar, PUNCTUATION_REGEX } from "./utils.ts";

const wordSegmenter = getWordSegmenter();

/**
 * Options for word navigation functions.
 * When omitted, uses the default Intl.Segmenter word segmentation.
 */
export interface WordNavigationOptions {
  /** Custom segmenter returning word segments for the given text. */
  segment?: (text: string) => Iterable<Intl.SegmentData>;
  /** Predicate identifying atomic segments that should be treated as single units (e.g. paste markers). */
  isAtomicSegment?: (segment: string) => boolean;
}

/**
 * Find the cursor position after moving one word backward from `cursor` in `text`.
 * Skips trailing whitespace, then stops at the next word/punctuation boundary.
 *
 * Pure function - does not mutate any state.
 */
export function findWordBackward(
  text: string,
  cursor: number,
  options?: WordNavigationOptions,
): number {
  if (cursor <= 0) return 0;

  const textBeforeCursor = text.slice(0, cursor);
  const segmentFn = options?.segment;
  const isAtomic = options?.isAtomicSegment;
  const segments = segmentFn
    ? [...segmentFn(textBeforeCursor)]
    : [...wordSegmenter.segment(textBeforeCursor)];
  let newCursor = cursor;

  // Skip trailing whitespace
  while (segments.length > 0) {
    const lastSegment = segments[segments.length - 1];
    if (lastSegment === undefined) break;
    if (isAtomic?.(lastSegment.segment)) break;
    if (!isWhitespaceChar(lastSegment.segment)) break;
    newCursor -= lastSegment.segment.length;
    segments.pop();
  }

  if (segments.length === 0) return newCursor;

  const lastSegment = segments[segments.length - 1];
  if (lastSegment === undefined) return newCursor;

  if (isAtomic?.(lastSegment.segment)) {
    // Skip one atomic segment.
    newCursor -= lastSegment.segment.length;
  } else if (lastSegment.isWordLike) {
    // Skip inside one word-like segment, preserving ASCII punctuation boundaries.
    const segment = lastSegment.segment;
    const matches = [...segment.matchAll(new RegExp(PUNCTUATION_REGEX, "g"))];
    // Only punctuation strictly inside the segment is a boundary to stop
    // after: a trailing match would produce a zero-length move and stall.
    let lastMatch: RegExpExecArray | undefined;
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const match = matches[index];
      if (match !== undefined && match.index + match[0].length < segment.length) {
        lastMatch = match;
        break;
      }
    }
    if (lastMatch === undefined) {
      newCursor -= segment.length;
    } else {
      newCursor -= segment.length - (lastMatch.index + lastMatch[0].length);
    }
  } else {
    // Skip non-word non-whitespace run (punctuation)
    while (segments.length > 0) {
      const punctuationSegment = segments[segments.length - 1];
      if (punctuationSegment === undefined) break;
      if (isAtomic?.(punctuationSegment.segment)) break;
      if (punctuationSegment.isWordLike) break;
      if (isWhitespaceChar(punctuationSegment.segment)) break;
      newCursor -= punctuationSegment.segment.length;
      segments.pop();
    }
  }

  return newCursor;
}

/**
 * Find the cursor position after moving one word forward from `cursor` in `text`.
 * Skips leading whitespace, then stops at the next word/punctuation boundary.
 *
 * Pure function - does not mutate any state.
 */
export function findWordForward(
  text: string,
  cursor: number,
  options?: WordNavigationOptions,
): number {
  if (cursor >= text.length) return text.length;

  const textAfterCursor = text.slice(cursor);
  const segmentFn = options?.segment;
  const isAtomic = options?.isAtomicSegment;
  const segments = segmentFn ? segmentFn(textAfterCursor) : wordSegmenter.segment(textAfterCursor);
  const iterator = segments[Symbol.iterator]();
  let next = iterator.next();
  let newCursor = cursor;

  // Skip leading whitespace
  while (!next.done) {
    const segment = next.value;
    if (segment === undefined) break;
    if (isAtomic?.(segment.segment)) break;
    if (!isWhitespaceChar(segment.segment)) break;
    newCursor += segment.segment.length;
    next = iterator.next();
  }

  if (next.done) return newCursor;

  if (isAtomic?.(next.value.segment)) {
    // Skip one atomic segment.
    newCursor += next.value.segment.length;
  } else if (next.value.isWordLike) {
    // Skip inside one word-like segment, preserving ASCII punctuation boundaries.
    newCursor += PUNCTUATION_REGEX.exec(next.value.segment)?.index ?? next.value.segment.length;
  } else {
    // Skip non-word non-whitespace run (punctuation)
    while (!next.done) {
      const segment = next.value;
      if (segment === undefined) break;
      if (isAtomic?.(segment.segment)) break;
      if (segment.isWordLike) break;
      if (isWhitespaceChar(segment.segment)) break;
      newCursor += segment.segment.length;
      next = iterator.next();
    }
  }

  return newCursor;
}
