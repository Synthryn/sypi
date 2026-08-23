export interface TextLineRange {
  readonly start: number;
  readonly end: number;
}

export interface TextWordSegment {
  readonly index: number;
  readonly segment: string;
  readonly isWordLike: boolean;
}

export class TextInputNavigationCache {
  #value: string | undefined;
  #lines: readonly TextLineRange[] | undefined;
  #words: readonly TextWordSegment[] | undefined;

  lines(value: string): readonly TextLineRange[] {
    this.reset(value);
    return this.#lines ?? [];
  }

  words(value: string): readonly TextWordSegment[] {
    this.reset(value);
    this.#words ??= wordSegments(value);
    return this.#words;
  }

  private reset(value: string): void {
    if (this.#value === value) return;
    this.#value = value;
    this.#lines = lineRanges(value);
    this.#words = undefined;
  }
}

export interface VerticalCursor {
  readonly cursor: number;
  readonly column: number;
}

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const punctuation = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/u;
const punctuationGlobal = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/gu;
const wordBoundaryRisk = /[\s_(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/u;

export function lineRanges(value: string): readonly TextLineRange[] {
  const lines: TextLineRange[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const breakLength = lineBreakLength(value, index);
    if (breakLength === 0) continue;
    lines.push({ start, end: index });
    index += breakLength - 1;
    start = index + 1;
  }
  lines.push({ start, end: value.length });
  return Object.freeze(lines);
}

/** Segment a value once so repeated word motions do not re-scan its prefix. */
export function wordSegments(value: string): readonly TextWordSegment[] {
  return Object.freeze(
    [...wordSegmenter.segment(value)].map((segment) =>
      Object.freeze({
        index: segment.index,
        segment: segment.segment,
        isWordLike: segment.isWordLike === true,
      }),
    ),
  );
}

export function lineIndexAt(lines: readonly TextLineRange[], cursor: number): number {
  let start = 0;
  let end = lines.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const line = lines[middle];
    if (line === undefined || line.start > cursor) end = middle;
    else start = middle + 1;
  }
  return Math.max(0, start - 1);
}

export function lineColumn(
  boundaries: readonly number[],
  line: TextLineRange,
  cursor: number,
): number {
  const first = lowerBound(boundaries, line.start);
  const last = upperBound(boundaries, line.end) - 1;
  const current = lowerBound(boundaries, Math.min(cursor, line.end));
  return Math.max(0, Math.min(current - first, last - first));
}

export function cursorAtColumn(
  boundaries: readonly number[],
  line: TextLineRange,
  column: number,
): number {
  const first = lowerBound(boundaries, line.start);
  const last = upperBound(boundaries, line.end) - 1;
  const target = Math.max(first, Math.min(first + Math.max(0, column), last));
  return boundaries[target] ?? line.end;
}

export function moveVertically(
  lines: readonly TextLineRange[],
  boundaries: readonly number[],
  cursor: number,
  direction: -1 | 1,
  preferredColumn: number | undefined,
): VerticalCursor {
  const currentLine = lineIndexAt(lines, cursor);
  const current = lines[currentLine];
  if (current === undefined) return { cursor, column: preferredColumn ?? 0 };
  const currentColumn = lineColumn(boundaries, current, cursor);
  const column = preferredColumn ?? currentColumn;
  const targetLine = lines[currentLine + direction];
  if (targetLine === undefined) return { cursor, column };
  return {
    cursor: cursorAtColumn(boundaries, targetLine, column),
    column,
  };
}

export function findWordBackward(
  text: string,
  cursor: number,
  segments = wordSegments(text),
): number {
  if (cursor <= 0) return 0;
  if (wordBoundaryRiskAt(segments, cursor, "backward")) {
    return findWordBackwardUncached(text, cursor);
  }
  let nextCursor = cursor;
  let segmentIndex = lowerWordSegmentIndex(segments, cursor) - 1;
  let segment = prefixWordSegment(segments[segmentIndex], text, cursor);
  while (segment !== undefined) {
    if (!isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segmentIndex -= 1;
    segment = segments[segmentIndex];
  }
  if (segment === undefined) return nextCursor;
  if (segment.isWordLike) {
    const matches = [...segment.segment.matchAll(punctuationGlobal)];
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const match = matches[index];
      if (match !== undefined && match.index + match[0].length < segment.segment.length) {
        return segment.index + match.index + match[0].length;
      }
    }
    return segment.index;
  }
  while (segment !== undefined) {
    if (segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segmentIndex -= 1;
    segment = segments[segmentIndex];
  }
  return nextCursor;
}

export function findWordForward(
  text: string,
  cursor: number,
  segments = wordSegments(text),
): number {
  if (cursor >= text.length) return text.length;
  if (wordBoundaryRiskAt(segments, cursor, "forward")) {
    return findWordForwardUncached(text, cursor);
  }
  let segmentIndex = firstWordSegmentAfter(segments, cursor);
  let segment = suffixWordSegment(segments[segmentIndex], text, cursor);
  let nextCursor = cursor;
  while (segment !== undefined) {
    if (!isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    segmentIndex += 1;
    segment = segments[segmentIndex];
  }
  if (segment === undefined) return nextCursor;
  if (segment.isWordLike) {
    const match = punctuation.exec(segment.segment);
    return nextCursor + (match?.index ?? segment.segment.length);
  }
  while (segment !== undefined) {
    if (segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    segmentIndex += 1;
    segment = segments[segmentIndex];
  }
  return nextCursor;
}

function lineBreakLength(value: string, index: number): number {
  const codePoint = value.codePointAt(index);
  if (codePoint === undefined) return 0;
  if (codePoint === 0x0d) return value.codePointAt(index + 1) === 0x0a ? 2 : 1;
  return codePoint === 0x0a ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    codePoint === 0x85 ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
    ? 1
    : 0;
}

function lowerWordSegmentIndex(segments: readonly TextWordSegment[], value: number): number {
  let start = 0;
  let end = segments.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const segment = segments[middle];
    if (segment === undefined || segment.index >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function firstWordSegmentAfter(segments: readonly TextWordSegment[], cursor: number): number {
  let start = 0;
  let end = segments.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const segment = segments[middle];
    if (segment === undefined || segment.index + segment.segment.length > cursor) end = middle;
    else start = middle + 1;
  }
  return start;
}

function prefixWordSegment(
  segment: TextWordSegment | undefined,
  text: string,
  cursor: number,
): TextWordSegment | undefined {
  if (segment === undefined) return undefined;
  const end = segment.index + segment.segment.length;
  if (segment.index >= cursor || end <= cursor) return segment;
  return {
    index: segment.index,
    segment: text.slice(segment.index, cursor),
    isWordLike: segment.isWordLike,
  };
}

function suffixWordSegment(
  segment: TextWordSegment | undefined,
  text: string,
  cursor: number,
): TextWordSegment | undefined {
  if (segment === undefined) return undefined;
  const end = segment.index + segment.segment.length;
  if (segment.index >= cursor || end <= cursor) return segment;
  return {
    index: cursor,
    segment: text.slice(cursor, end),
    isWordLike: segment.isWordLike,
  };
}

function wordBoundaryRiskAt(
  segments: readonly TextWordSegment[],
  cursor: number,
  direction: "backward" | "forward",
): boolean {
  const index =
    direction === "backward"
      ? lowerWordSegmentIndex(segments, cursor) - 1
      : firstWordSegmentAfter(segments, cursor);
  const segment = segments[index];
  return segment !== undefined && wordBoundaryRisk.test(segment.segment);
}

function findWordBackwardUncached(text: string, cursor: number): number {
  const segments = [...wordSegmenter.segment(text.slice(0, cursor))];
  let nextCursor = cursor;
  while (segments.length > 0) {
    const segment = segments[segments.length - 1];
    if (segment === undefined || !isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segments.pop();
  }
  const last = segments[segments.length - 1];
  if (last === undefined) return nextCursor;
  if (last.isWordLike) {
    const matches = [...last.segment.matchAll(punctuationGlobal)];
    for (let index = matches.length - 1; index >= 0; index -= 1) {
      const match = matches[index];
      if (match !== undefined && match.index + match[0].length < last.segment.length) {
        return last.index + match.index + match[0].length;
      }
    }
    return last.index;
  }
  if (isWhitespace(last.segment)) return nextCursor;
  while (segments.length > 0) {
    const segment = segments[segments.length - 1];
    if (segment === undefined || segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor -= segment.segment.length;
    segments.pop();
  }
  return nextCursor;
}

function findWordForwardUncached(text: string, cursor: number): number {
  const segments = wordSegmenter.segment(text.slice(cursor));
  const iterator = segments[Symbol.iterator]();
  let next = iterator.next();
  let nextCursor = cursor;
  while (!next.done) {
    const segment = next.value;
    if (segment === undefined || !isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    next = iterator.next();
  }
  if (next.done) return nextCursor;
  const first = next.value;
  if (first.isWordLike) {
    const match = punctuation.exec(first.segment);
    return nextCursor + (match?.index ?? first.segment.length);
  }
  if (isWhitespace(first.segment)) return nextCursor;
  while (!next.done) {
    const segment = next.value;
    if (segment === undefined || segment.isWordLike || isWhitespace(segment.segment)) break;
    nextCursor += segment.segment.length;
    next = iterator.next();
  }
  return nextCursor;
}

function isWhitespace(value: string): boolean {
  return value.length > 0 && /^\s+$/u.test(value);
}

function lowerBound(values: readonly number[], value: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const current = values[middle];
    if (current === undefined || current >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function upperBound(values: readonly number[], value: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const current = values[middle];
    if (current === undefined || current > value) end = middle;
    else start = middle + 1;
  }
  return start;
}
