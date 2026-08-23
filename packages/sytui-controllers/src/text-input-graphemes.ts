import { segmentUnicode } from "@sytui/core";

import { ControllerInputError } from "./shared.ts";

export function isIndependentAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x20 || codeUnit > 0x7e) return false;
  }
  return true;
}

export interface GraphemeMetrics {
  readonly boundaries: readonly number[];
  readonly widths: readonly number[];
}

/** Segment once when callers need both edit boundaries and terminal-cell widths. */
export function graphemeMetrics(value: string): GraphemeMetrics {
  if (isIndependentAscii(value)) {
    return Object.freeze({
      boundaries: asciiBoundaries(value.length),
      widths: Object.freeze(Array<number>(value.length).fill(1)),
    });
  }
  const segmentation = segmentUnicode({ text: value });
  if (!segmentation.ok) {
    throw new ControllerInputError("text could not be segmented into grapheme boundaries");
  }
  const boundaries = [0];
  const widths: number[] = [];
  for (const cluster of segmentation.value.clusters) {
    const previous = boundaries[boundaries.length - 1];
    if (previous !== undefined && cluster.sourceEnd > previous) {
      boundaries.push(cluster.sourceEnd);
      widths.push(cluster.width);
    }
  }
  if (boundaries[boundaries.length - 1] !== value.length) boundaries.push(value.length);
  if (widths.length < boundaries.length - 1) widths.push(1);
  return Object.freeze({
    boundaries: Object.freeze(boundaries),
    widths: Object.freeze(widths),
  });
}

export function graphemeBoundaries(value: string): readonly number[] {
  return graphemeMetrics(value).boundaries;
}

export function spliceIndependentMetrics(
  previous: GraphemeMetrics,
  start: number,
  end: number,
  insertedLength: number,
): GraphemeMetrics {
  const boundaries = spliceIndependentBoundaries(previous.boundaries, start, end, insertedLength);
  return Object.freeze({
    boundaries,
    widths: Object.freeze(Array<number>(Math.max(0, boundaries.length - 1)).fill(1)),
  });
}

export function spliceIndependentBoundaries(
  boundaries: readonly number[],
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  const removedLength = end - start;
  const nextLength = boundaries.length - removedLength + insertedLength;
  const next: number[] = [];
  next.length = nextLength;
  let index = 0;
  while (index <= start) {
    next[index] = index;
    index += 1;
  }
  while (index <= start + insertedLength) {
    next[index] = index;
    index += 1;
  }
  const delta = insertedLength - removedLength;
  for (let oldIndex = end + 1; oldIndex < boundaries.length; oldIndex += 1) {
    next[oldIndex + delta] = boundaries[oldIndex] + delta;
  }
  return Object.freeze(next);
}

export function incrementalGraphemeBoundaries(
  previous: readonly number[],
  nextValue: string,
  start: number,
  end: number,
  insertedLength: number,
): readonly number[] {
  return incrementalGraphemeMetrics(
    { boundaries: previous, widths: previous.slice(0, -1).map(() => 1) },
    nextValue,
    start,
    end,
    insertedLength,
  ).boundaries;
}

export function incrementalGraphemeMetrics(
  previous: GraphemeMetrics,
  nextValue: string,
  start: number,
  end: number,
  insertedLength: number,
): GraphemeMetrics {
  const clusterCount = previous.boundaries.length - 1;
  const startIndex = lowerBound(previous.boundaries, start);
  const endIndex = lowerBound(previous.boundaries, end);
  let leftIndex = Math.max(0, startIndex - 1);
  let rightIndex = Math.min(clusterCount, endIndex + 1);
  const delta = insertedLength - (end - start);

  while (true) {
    const left = previous.boundaries[leftIndex] ?? 0;
    const oldRight =
      previous.boundaries[rightIndex] ?? previous.boundaries[previous.boundaries.length - 1] ?? 0;
    const right = oldRight + delta;
    const local = graphemeMetrics(nextValue.slice(left, right));
    const leftStable =
      leftIndex === 0 ||
      local.boundaries[1] === (previous.boundaries[leftIndex + 1] ?? left) - left;
    const lastLocalIndex = local.boundaries.length - 2;
    const rightStable =
      rightIndex === clusterCount ||
      local.boundaries[lastLocalIndex] ===
        right - (oldRight - (previous.boundaries[rightIndex - 1] ?? oldRight)) - left;
    if ((leftStable && rightStable) || (leftIndex === 0 && rightIndex === clusterCount)) {
      return spliceLocalMetrics(previous, local, leftIndex, rightIndex, delta);
    }
    if (!leftStable && leftIndex > 0) leftIndex -= 1;
    if (!rightStable && rightIndex < clusterCount) rightIndex += 1;
  }
}

function spliceLocalMetrics(
  previous: GraphemeMetrics,
  local: GraphemeMetrics,
  leftIndex: number,
  rightIndex: number,
  delta: number,
): GraphemeMetrics {
  const left = previous.boundaries[leftIndex] ?? 0;
  const nextBoundaries: number[] = previous.boundaries.slice(0, leftIndex + 1);
  for (let index = 1; index < local.boundaries.length; index += 1) {
    const boundary = local.boundaries[index];
    if (boundary !== undefined) nextBoundaries.push(left + boundary);
  }
  for (let index = rightIndex + 1; index < previous.boundaries.length; index += 1) {
    const boundary = previous.boundaries[index];
    if (boundary !== undefined) nextBoundaries.push(boundary + delta);
  }
  const nextWidths: number[] = previous.widths.slice(0, leftIndex);
  nextWidths.push(...local.widths);
  nextWidths.push(...previous.widths.slice(rightIndex));
  return Object.freeze({
    boundaries: Object.freeze(nextBoundaries),
    widths: Object.freeze(nextWidths),
  });
}

function asciiBoundaries(length: number): readonly number[] {
  const boundaries: number[] = [];
  for (let index = 0; index <= length; index += 1) boundaries.push(index);
  return Object.freeze(boundaries);
}

export function previousBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[lowerBound(boundaries, cursor) - 1] ?? 0;
}

export function nextBoundary(boundaries: readonly number[], cursor: number): number {
  return boundaries[upperBound(boundaries, cursor)] ?? boundaries[boundaries.length - 1] ?? cursor;
}

export function cursorBoundary(boundaries: readonly number[], cursor: number): number {
  const index = lowerBound(boundaries, cursor);
  return boundaries[index] === cursor
    ? cursor
    : (boundaries[index] ?? boundaries[boundaries.length - 1] ?? cursor);
}

export function floorGraphemeBoundary(boundaries: readonly number[], cursor: number): number {
  const ceiling = cursorBoundary(boundaries, cursor);
  return ceiling === cursor ? cursor : previousBoundary(boundaries, ceiling);
}

export function ceilingGraphemeBoundary(boundaries: readonly number[], cursor: number): number {
  return cursorBoundary(boundaries, cursor);
}

function lowerBound(boundaries: readonly number[], value: number): number {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary >= value) end = middle;
    else start = middle + 1;
  }
  return start;
}

function upperBound(boundaries: readonly number[], value: number): number {
  let start = 0;
  let end = boundaries.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const boundary = boundaries[middle];
    if (boundary === undefined || boundary > value) end = middle;
    else start = middle + 1;
  }
  return start;
}
