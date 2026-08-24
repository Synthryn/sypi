import {
  success,
  type DocumentLineRange,
  type DocumentLineWindow,
  type DocumentResult,
  type DocumentSource,
} from "./document-source.ts";
import type { DocumentLineEdit } from "./document-editor-helpers.ts";

export interface DocumentLineMapSegment {
  readonly currentStart: number;
  readonly currentEnd: number;
  readonly sourceStart: number | undefined;
}

export function createDocumentLineMap(
  lineCount: number | undefined,
): readonly DocumentLineMapSegment[] | null {
  if (lineCount === undefined) return null;
  if (lineCount === 0) return Object.freeze([]);
  return Object.freeze([Object.freeze({ currentStart: 0, currentEnd: lineCount, sourceStart: 0 })]);
}

export function applyDocumentLineMapEdit(
  segments: readonly DocumentLineMapSegment[],
  edit: DocumentLineEdit,
): readonly DocumentLineMapSegment[] {
  if (segments.length === 0) return segments;
  const oldLineCount = segments[segments.length - 1]?.currentEnd ?? 0;
  const start = Math.min(Math.max(0, edit.afterStartLine), oldLineCount);
  const deleted = Math.min(edit.deletedLines, oldLineCount - start);
  const inserted = edit.insertedLines;
  // Keep the line containing an edit out of the source map. Even when the
  // edit only removes a newline, its two adjacent lines can merge and the
  // source text no longer describes the resulting line.
  const removedLength = deleted + 1;
  const oldEnd = start + removedLength;
  const changedLength = inserted + 1;
  const replacementDelta = changedLength - removedLength;
  const next: DocumentLineMapSegment[] = [];
  for (const segment of segments) {
    if (segment.currentEnd <= start) {
      next.push(segment);
      continue;
    }
    if (segment.currentStart >= oldEnd) {
      next.push({
        currentStart: segment.currentStart + replacementDelta,
        currentEnd: segment.currentEnd + replacementDelta,
        sourceStart: segment.sourceStart,
      });
      continue;
    }
    if (segment.currentStart < start) {
      next.push({
        currentStart: segment.currentStart,
        currentEnd: start,
        sourceStart: segment.sourceStart,
      });
    }
    if (segment.currentEnd > oldEnd) {
      const sourceOffset = oldEnd - segment.currentStart;
      const suffixStart = start + changedLength;
      next.push({
        currentStart: suffixStart,
        currentEnd: suffixStart + segment.currentEnd - oldEnd,
        sourceStart:
          segment.sourceStart === undefined ? undefined : segment.sourceStart + sourceOffset,
      });
    }
  }
  if (changedLength > 0) {
    next.push({ currentStart: start, currentEnd: start + changedLength, sourceStart: undefined });
  }
  next.sort((left, right) => left.currentStart - right.currentStart);
  return compactDocumentLineMap(next);
}

export function readDocumentLineMapWindow(
  segments: readonly DocumentLineMapSegment[] | null,
  range: DocumentLineRange,
  source: DocumentSource,
  generation: bigint,
  revision: bigint,
  totalLines: number | undefined,
): DocumentResult<DocumentLineWindow> | undefined {
  if (segments === null || range.start === range.end) return undefined;
  let current = range.start;
  let sourceStart: number | undefined;
  let sourceEnd: number | undefined;
  while (current < range.end) {
    const segment = segments.find(
      (candidate) => current >= candidate.currentStart && current < candidate.currentEnd,
    );
    if (segment === undefined || segment.sourceStart === undefined) return undefined;
    const spanEnd = Math.min(range.end, segment.currentEnd);
    const candidateSourceStart = segment.sourceStart + current - segment.currentStart;
    const candidateSourceEnd = candidateSourceStart + spanEnd - current;
    if (sourceStart === undefined) sourceStart = candidateSourceStart;
    else if (sourceEnd !== candidateSourceStart) return undefined;
    sourceEnd = candidateSourceEnd;
    current = spanEnd;
  }
  if (sourceStart === undefined || sourceEnd === undefined) return undefined;
  const result = source.lineWindow({ start: sourceStart, end: sourceEnd });
  if (!result.ok) return undefined;
  return success(
    Object.freeze({
      ...result.value,
      generation,
      revision,
      start: range.start,
      end: range.end,
      lines: Object.freeze(
        result.value.lines.map((line, index) =>
          Object.freeze({ ...line, index: range.start + index, range: null }),
        ),
      ),
      totalLines,
    }),
  );
}

function compactDocumentLineMap(
  segments: readonly DocumentLineMapSegment[],
): readonly DocumentLineMapSegment[] {
  const compacted: DocumentLineMapSegment[] = [];
  for (const segment of segments) {
    if (segment.currentStart >= segment.currentEnd) continue;
    const previous = compacted.at(-1);
    const contiguousSource =
      previous?.sourceStart !== undefined &&
      segment.sourceStart !== undefined &&
      previous.sourceStart + (previous.currentEnd - previous.currentStart) === segment.sourceStart;
    if (
      previous !== undefined &&
      previous.currentEnd === segment.currentStart &&
      (previous.sourceStart === segment.sourceStart || contiguousSource)
    ) {
      compacted[compacted.length - 1] = {
        currentStart: previous.currentStart,
        currentEnd: segment.currentEnd,
        sourceStart: previous.sourceStart,
      };
    } else {
      compacted.push(segment);
    }
  }
  return Object.freeze(compacted.map((segment) => Object.freeze(segment)));
}
