import { segmentUnicode } from "@sytui/core";

import { ControllerInputError } from "./shared.ts";

export function isIndependentAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x20 || codeUnit > 0x7e) return false;
  }
  return true;
}

export function graphemeBoundaries(value: string): readonly number[] {
  if (isIndependentAscii(value)) return asciiBoundaries(value.length);
  const segmentation = segmentUnicode({ text: value });
  if (!segmentation.ok) {
    throw new ControllerInputError("text could not be segmented into grapheme boundaries");
  }
  const boundaries = [0];
  for (const cluster of segmentation.value.clusters) {
    const previous = boundaries[boundaries.length - 1];
    if (previous !== undefined && cluster.sourceEnd > previous) boundaries.push(cluster.sourceEnd);
  }
  if (boundaries[boundaries.length - 1] !== value.length) boundaries.push(value.length);
  return Object.freeze(boundaries);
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
  const clusterCount = previous.length - 1;
  const startIndex = lowerBound(previous, start);
  const endIndex = lowerBound(previous, end);
  let leftIndex = Math.max(0, startIndex - 1);
  let rightIndex = Math.min(clusterCount, endIndex + 1);
  const delta = insertedLength - (end - start);

  while (true) {
    const left = previous[leftIndex] ?? 0;
    const oldRight = previous[rightIndex] ?? previous[previous.length - 1] ?? 0;
    const right = oldRight + delta;
    const local = graphemeBoundaries(nextValue.slice(left, right));
    const leftStable = leftIndex === 0 || local[1] === (previous[leftIndex + 1] ?? left) - left;
    const lastLocalIndex = local.length - 2;
    const rightStable =
      rightIndex === clusterCount ||
      local[lastLocalIndex] === right - (oldRight - (previous[rightIndex - 1] ?? oldRight)) - left;
    if ((leftStable && rightStable) || (leftIndex === 0 && rightIndex === clusterCount)) {
      return spliceLocalBoundaries(previous, local, leftIndex, rightIndex, delta);
    }
    if (!leftStable && leftIndex > 0) leftIndex -= 1;
    if (!rightStable && rightIndex < clusterCount) rightIndex += 1;
  }
}

function spliceLocalBoundaries(
  previous: readonly number[],
  local: readonly number[],
  leftIndex: number,
  rightIndex: number,
  delta: number,
): readonly number[] {
  const left = previous[leftIndex] ?? 0;
  const next: number[] = previous.slice(0, leftIndex + 1);
  for (let index = 1; index < local.length; index += 1) {
    const boundary = local[index];
    if (boundary !== undefined) next.push(left + boundary);
  }
  for (let index = rightIndex + 1; index < previous.length; index += 1) {
    const boundary = previous[index];
    if (boundary !== undefined) next.push(boundary + delta);
  }
  return Object.freeze(next);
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
