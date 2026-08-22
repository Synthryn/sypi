export interface TextLineRange {
  readonly start: number;
  readonly end: number;
}

export interface VerticalCursor {
  readonly cursor: number;
  readonly column: number;
}

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const punctuation = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/u;
const punctuationGlobal = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/gu;

export function lineRanges(value: string): readonly TextLineRange[] {
  const lines: TextLineRange[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "\n") continue;
    lines.push({ start, end: index });
    start = index + 1;
  }
  lines.push({ start, end: value.length });
  return Object.freeze(lines);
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

export function findWordBackward(text: string, cursor: number): number {
  if (cursor <= 0) return 0;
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

export function findWordForward(text: string, cursor: number): number {
  if (cursor >= text.length) return text.length;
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
