import type { FrameIndex, FrameSpan } from "./encoder.ts";

const EMPTY_SPAN_SIGNATURE = "empty";
const SPAN_SIGNATURE_CACHE = new WeakMap<FrameIndex, readonly (readonly string[])[]>();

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
  const targetSignatures = indexedSpanSignatures(frame)[row] ?? [];
  const previousSignatures = indexedSpanSignatures(baseline)[row] ?? [];
  const runs: Array<{ start: number; end: number }> = [];
  let targetIndex = 0;
  let previousIndex = 0;
  let column = 0;
  let start = -1;
  while (column < frame.columns) {
    targetIndex = advancePastEndedSpan(target, targetIndex, column);
    previousIndex = advancePastEndedSpan(previous, previousIndex, column);
    const targetSpan = target[targetIndex];
    const previousSpan = previous[previousIndex];
    const targetActive = targetSpan !== undefined && targetSpan.startColumn <= column;
    const previousActive = previousSpan !== undefined && previousSpan.startColumn <= column;
    const targetBoundary = targetActive
      ? spanEnd(targetSpan)
      : (targetSpan?.startColumn ?? frame.columns);
    const previousBoundary = previousActive
      ? spanEnd(previousSpan)
      : (previousSpan?.startColumn ?? frame.columns);
    const end = Math.min(targetBoundary, previousBoundary, frame.columns);
    if (end <= column) {
      // A validated CellFrame cannot contain an invalid span, but avoid a
      // stuck sweep if a caller supplies a hand-built FrameIndex.
      if (targetSpan !== undefined) targetIndex += 1;
      if (previousSpan !== undefined) previousIndex += 1;
      continue;
    }
    const targetSignature = targetActive
      ? (targetSignatures[targetIndex] ?? EMPTY_SPAN_SIGNATURE)
      : EMPTY_SPAN_SIGNATURE;
    const previousSignature = previousActive
      ? (previousSignatures[previousIndex] ?? EMPTY_SPAN_SIGNATURE)
      : EMPTY_SPAN_SIGNATURE;
    const equal = targetSignature === previousSignature;
    if (equal) {
      if (start !== -1) {
        runs.push({ start, end: column });
        start = -1;
      }
    } else if (start === -1) {
      start = column;
    }
    column = end;
  }
  if (start !== -1) runs.push({ start, end: frame.columns });
  return mergeExpandedRuns(runs, frame, baseline, row);
}

function spanEnd(span: FrameSpan): number {
  return span.startColumn + span.width;
}

function advancePastEndedSpan(spans: readonly FrameSpan[], index: number, column: number): number {
  while (index < spans.length) {
    const span = spans[index];
    if (span === undefined || spanEnd(span) > column) return index;
    index += 1;
  }
  return index;
}

function indexedSpanSignatures(frame: FrameIndex): readonly (readonly string[])[] {
  const cached = SPAN_SIGNATURE_CACHE.get(frame);
  if (cached !== undefined) return cached;
  const signatures = frame.rowSpans.map((spans) =>
    spans.map((span) => {
      const style = frame.styles.get(span.styleId);
      const link = span.linkId === null ? null : (frame.links.get(span.linkId)?.uri ?? null);
      return (
        JSON.stringify([
          span.startColumn,
          span.width,
          span.text,
          style === undefined ? null : [style.foreground, style.background, style.attributes],
          link,
        ]) ?? ""
      );
    }),
  );
  SPAN_SIGNATURE_CACHE.set(frame, signatures);
  return signatures;
}

function mergeExpandedRuns(
  runs: readonly Readonly<{ readonly start: number; readonly end: number }>[],
  frame: FrameIndex,
  baseline: FrameIndex,
  row: number,
): readonly Readonly<{ readonly start: number; readonly end: number }>[] {
  const target = frame.rowSpans[row] ?? [];
  const previous = baseline.rowSpans[row] ?? [];
  const spanRanges = mergedSpanRanges(target, previous);
  const merged: Array<{ start: number; end: number }> = [];
  let rangeIndex = 0;
  for (const run of runs) {
    while (rangeIndex < spanRanges.length && (spanRanges[rangeIndex]?.end ?? 0) <= run.start) {
      rangeIndex += 1;
    }
    let start = run.start;
    let end = run.end;
    let overlappingIndex = rangeIndex;
    while (
      overlappingIndex < spanRanges.length &&
      (spanRanges[overlappingIndex]?.start ?? frame.columns) < end &&
      (spanRanges[overlappingIndex]?.end ?? 0) > start
    ) {
      const range = spanRanges[overlappingIndex];
      if (range === undefined) break;
      start = Math.min(start, range.start);
      end = Math.max(end, range.end);
      overlappingIndex += 1;
    }
    rangeIndex = overlappingIndex;
    const expandedRun = { start, end };
    const priorRun = merged.at(-1);
    if (priorRun !== undefined && expandedRun.start <= priorRun.end) {
      priorRun.end = Math.max(priorRun.end, expandedRun.end);
    } else {
      merged.push(expandedRun);
    }
  }
  if (merged[0]?.start === 0) {
    const end = merged[0].end;
    for (const span of target) {
      if (span.startColumn === end) {
        merged[0].end += span.width;
        break;
      }
    }
  }
  return merged;
}

interface SpanRange {
  start: number;
  end: number;
}

function mergedSpanRanges(
  target: readonly FrameSpan[],
  previous: readonly FrameSpan[],
): SpanRange[] {
  const ranges: SpanRange[] = [];
  let targetIndex = 0;
  let previousIndex = 0;
  while (targetIndex < target.length || previousIndex < previous.length) {
    const targetSpan = target[targetIndex];
    const previousSpan = previous[previousIndex];
    const useTarget =
      previousSpan === undefined ||
      (targetSpan !== undefined && targetSpan.startColumn <= previousSpan.startColumn);
    const span = useTarget ? targetSpan : previousSpan;
    if (span === undefined) break;
    if (useTarget) targetIndex += 1;
    else previousIndex += 1;
    const range = ranges.at(-1);
    if (range !== undefined && span.startColumn < range.end) {
      range.end = Math.max(range.end, spanEnd(span));
    } else {
      ranges.push({ start: span.startColumn, end: spanEnd(span) });
    }
  }
  return ranges;
}
