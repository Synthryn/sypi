import type { CellStyleRecord } from "@sytui/spec";

import type { FrameIndex, FrameSpan } from "./encoder.ts";

export function hasAnsiOutput(
  frame: FrameIndex,
  baseline: FrameIndex | null,
  fullFrame: boolean,
): boolean {
  if (fullFrame || baseline === null) return true;
  if (!sameCursor(frame.cursor, baseline.cursor)) return true;
  for (let row = 0; row < frame.rows; row += 1) {
    if (changedRuns(frame, baseline, row).length > 0) return true;
  }
  return false;
}

export function sameCursor(left: FrameIndex["cursor"], right: FrameIndex["cursor"]): boolean {
  if (left === null || right === null) return left === right;
  return left.column === right.column && left.row === right.row && left.visible === right.visible;
}

export function changedRuns(
  frame: FrameIndex,
  baseline: FrameIndex,
  row: number,
): readonly Readonly<{ readonly start: number; readonly end: number }>[] {
  if (frame.rowSignatures[row] === baseline.rowSignatures[row]) return [];
  const target = frame.rowSpans[row] ?? [];
  const previous = baseline.rowSpans[row] ?? [];
  const boundaries = new Set<number>([0, frame.columns]);
  for (const span of target) {
    boundaries.add(span.startColumn);
    boundaries.add(span.startColumn + span.width);
  }
  for (const span of previous) {
    boundaries.add(span.startColumn);
    boundaries.add(span.startColumn + span.width);
  }
  const points = [...boundaries].toSorted((left, right) => left - right);
  const runs: Array<{ start: number; end: number }> = [];
  let start = -1;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const column = points[index] ?? 0;
    const equal =
      spanSignature(frame, spanAt(target, column)) ===
      spanSignature(baseline, spanAt(previous, column));
    if (equal) {
      if (start !== -1) {
        runs.push({ start, end: column });
        start = -1;
      }
    } else if (start === -1) {
      start = column;
    }
  }
  if (start !== -1) runs.push({ start, end: frame.columns });
  return mergeExpandedRuns(runs, frame, baseline, row);
}

function spanAt(spans: readonly FrameSpan[], column: number): FrameSpan | null {
  for (const span of spans) {
    if (span.startColumn <= column && column < span.startColumn + span.width) return span;
  }
  return null;
}

function spanSignature(frame: FrameIndex, span: FrameSpan | null): string {
  if (span === null) return "empty";
  const style = frame.styles.get(span.styleId);
  const link = span.linkId === null ? null : (frame.links.get(span.linkId)?.uri ?? null);
  return (
    JSON.stringify([
      span.startColumn,
      span.width,
      span.text,
      style === undefined ? null : styleSignature(style),
      link,
    ]) ?? ""
  );
}

function mergeExpandedRuns(
  runs: readonly Readonly<{ readonly start: number; readonly end: number }>[],
  frame: FrameIndex,
  baseline: FrameIndex,
  row: number,
): readonly Readonly<{ readonly start: number; readonly end: number }>[] {
  const merged: Array<{ start: number; end: number }> = [];
  for (const run of runs.map((value) => expandRun(value, frame, baseline, row))) {
    const previous = merged.at(-1);
    if (previous !== undefined && run.start <= previous.end) {
      previous.end = Math.max(previous.end, run.end);
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

function expandRun(
  initial: Readonly<{ readonly start: number; readonly end: number }>,
  frame: FrameIndex,
  baseline: FrameIndex,
  row: number,
): Readonly<{ readonly start: number; readonly end: number }> {
  let start = initial.start;
  let end = initial.end;
  let changed = true;
  while (changed) {
    changed = false;
    for (const span of [...(frame.rowSpans[row] ?? []), ...(baseline.rowSpans[row] ?? [])]) {
      const spanEnd = span.startColumn + span.width;
      if (span.startColumn < end && spanEnd > start) {
        changed ||= span.startColumn < start || spanEnd > end;
        start = Math.min(start, span.startColumn);
        end = Math.max(end, spanEnd);
      }
    }
  }
  if (start === 0) {
    for (const span of frame.rowSpans[row] ?? []) {
      if (span.startColumn === end) {
        end += span.width;
        break;
      }
    }
  }
  return { start, end };
}

function styleSignature(style: CellStyleRecord): readonly [string, string, readonly string[]] {
  return [style.foreground, style.background, style.attributes];
}
