import {
  lineColumn,
  lineIndexAt,
  lineRanges,
  type TextLineRange,
} from "./text-input-navigation.ts";
import { segmentUnicode } from "@sytui/core";
import { isFiniteInteger } from "./shared.ts";
import { isIndependentAscii } from "./text-input-graphemes.ts";

/** Safe upper bound for editor viewport dimensions. */
export const MAX_TEXT_INPUT_VIEWPORT_DIMENSION = 65_536;

/** Defaults used until a host supplies the measured editor rectangle. */
export const DEFAULT_TEXT_INPUT_VIEWPORT = Object.freeze({
  width: 80,
  height: 24,
});

export interface TextInputViewport {
  /** First logical line visible in the editor. */
  readonly topLine: number;
  /** First grapheme column visible on each logical line. */
  readonly leftColumn: number;
  /** Editor width measured in terminal cells. */
  readonly width: number;
  /** Editor height measured in terminal rows. */
  readonly height: number;
}

export interface TextInputViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface TextInputCaret {
  /** Zero-based logical line containing the caret. */
  readonly line: number;
  /** Grapheme column within the logical line. */
  readonly column: number;
}

export interface TextInputVisualMetrics {
  readonly boundaries: readonly number[];
  readonly widths: readonly number[];
  /** Optional prefix terminal-cell offsets for O(log n) caret reveal. */
  readonly cellOffsets?: readonly number[];
  /** Optional cached source classification to avoid rescanning long values. */
  readonly independentAscii?: boolean;
}

export function textInputViewport(
  size: TextInputViewportSize = DEFAULT_TEXT_INPUT_VIEWPORT,
): TextInputViewport {
  return Object.freeze({
    topLine: 0,
    leftColumn: 0,
    width: size.width,
    height: size.height,
  });
}

/** Keep an editor viewport within its document and reveal the active caret. */
export function revealTextInputCaret(
  viewport: TextInputViewport,
  caret: TextInputCaret,
  lineCount: number,
  value?: string,
  metrics?: TextInputVisualMetrics,
  lines?: readonly TextLineRange[],
): TextInputViewport {
  const maxTopLine = Math.max(0, lineCount - viewport.height);
  const topLine = Math.min(
    maxTopLine,
    caret.line < viewport.topLine
      ? caret.line
      : caret.line >= viewport.topLine + viewport.height
        ? caret.line - viewport.height + 1
        : viewport.topLine,
  );
  const leftColumn =
    value === undefined
      ? revealGraphemeColumn(viewport, caret)
      : revealVisualColumn(viewport, caret, value, metrics, lines);
  return Object.freeze({ ...viewport, topLine, leftColumn });
}

function revealGraphemeColumn(viewport: TextInputViewport, caret: TextInputCaret): number {
  return caret.column < viewport.leftColumn
    ? caret.column
    : caret.column >= viewport.leftColumn + viewport.width
      ? caret.column - viewport.width + 1
      : viewport.leftColumn;
}

/**
 * Keep the logical grapheme offset aligned with the terminal-cell viewport.
 * A controller snapshot cannot expose a cell column because the public caret
 * contract is grapheme based; measuring the active line here prevents wide
 * clusters from placing the caret past the editor's right edge.
 */
function revealVisualColumn(
  viewport: TextInputViewport,
  caret: TextInputCaret,
  value: string,
  metrics: TextInputVisualMetrics | undefined,
  cachedLines: readonly TextLineRange[] | undefined,
): number {
  if (metrics?.independentAscii === true || (metrics === undefined && isIndependentAscii(value))) {
    return revealGraphemeColumn(viewport, caret);
  }
  const lines = cachedLines ?? lineRanges(value);
  const line = lines[caret.line];
  if (line === undefined) return revealGraphemeColumn(viewport, caret);
  const visual = visualLineMetrics(value, line, metrics);
  if (visual === undefined) return revealGraphemeColumn(viewport, caret);
  const count = visual.endIndex - visual.startIndex;
  const caretIndex = Math.min(caret.column, count);
  const currentIndex = Math.min(viewport.leftColumn, count);
  const baseCell = visual.cellOffsets[visual.startIndex] ?? visual.baseCell;
  const caretCell = (visual.cellOffsets[visual.startIndex + caretIndex] ?? baseCell) - baseCell;
  const currentCell = (visual.cellOffsets[visual.startIndex + currentIndex] ?? baseCell) - baseCell;
  if (caretCell < currentCell) return caret.column;
  if (caretCell - currentCell < viewport.width) return currentIndex;
  const targetCell = baseCell + caretCell - viewport.width + 1;
  const startIndex = lowerBoundRange(
    visual.cellOffsets,
    targetCell,
    visual.startIndex,
    visual.endIndex + 1,
  );
  return Math.min(count, Math.max(currentIndex, startIndex - visual.startIndex));
}

interface VisualLineMetrics {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly cellOffsets: readonly number[];
  readonly baseCell: number;
}

function visualLineMetrics(
  value: string,
  line: TextLineRange,
  metrics: TextInputVisualMetrics | undefined,
): VisualLineMetrics | undefined {
  if (metrics === undefined || metrics.boundaries.length !== metrics.widths.length + 1) {
    const segmented = segmentUnicode({ text: value.slice(line.start, line.end) });
    if (!segmented.ok) return undefined;
    const offsets = Array.from<number>({ length: segmented.value.clusters.length + 1 });
    offsets[0] = 0;
    for (let index = 0; index < segmented.value.clusters.length; index += 1) {
      offsets[index + 1] = (offsets[index] ?? 0) + (segmented.value.clusters[index]?.width ?? 0);
    }
    return {
      startIndex: 0,
      endIndex: segmented.value.clusters.length,
      cellOffsets: offsets,
      baseCell: 0,
    };
  }
  const start = lowerBound(metrics.boundaries, line.start);
  const end = lowerBound(metrics.boundaries, line.end);
  if (start > end || end > metrics.widths.length) return undefined;
  const cachedOffsets = metrics.cellOffsets;
  if (cachedOffsets !== undefined && cachedOffsets.length === metrics.boundaries.length) {
    return { startIndex: start, endIndex: end, cellOffsets: cachedOffsets, baseCell: 0 };
  }
  const offsets = Array.from<number>({ length: end - start + 1 });
  offsets[0] = 0;
  for (let index = start; index < end; index += 1) {
    offsets[index - start + 1] = (offsets[index - start] ?? 0) + (metrics.widths[index] ?? 0);
  }
  return { startIndex: 0, endIndex: end - start, cellOffsets: offsets, baseCell: 0 };
}

function lowerBound(values: readonly number[], target: number): number {
  let start = 0;
  let end = values.length;
  while (start < end) {
    const middle = start + Math.floor((end - start) / 2);
    const value = values[middle];
    if (value === undefined || value >= target) end = middle;
    else start = middle + 1;
  }
  return start;
}

function lowerBoundRange(
  values: readonly number[],
  target: number,
  start: number,
  end: number,
): number {
  let first = start;
  let last = end;
  while (first < last) {
    const middle = first + Math.floor((last - first) / 2);
    const value = values[middle];
    if (value === undefined || value >= target) last = middle;
    else first = middle + 1;
  }
  return first;
}

/** Clamp an explicitly requested scroll position without moving the caret. */
export function clampTextInputViewport(
  viewport: TextInputViewport,
  lineCount: number,
  topLine: number,
  leftColumn: number,
): TextInputViewport {
  return Object.freeze({
    ...viewport,
    topLine: Math.min(Math.max(0, topLine), Math.max(0, lineCount - viewport.height)),
    leftColumn: Math.max(0, leftColumn),
  });
}

/** Derive a logical caret position from a UTF-16 offset and grapheme boundaries. */
export function textInputCaret(
  value: string,
  boundaries: readonly number[],
  cursor: number,
  lines = lineRanges(value),
): TextInputCaret {
  const lineIndex = lineIndexAt(lines, cursor);
  const line = lines[lineIndex] ?? ({ start: 0, end: value.length } satisfies TextLineRange);
  return Object.freeze({
    line: lineIndex,
    column: lineColumn(boundaries, line, cursor),
  });
}

export function sameTextInputCaret(left: TextInputCaret, right: TextInputCaret): boolean {
  return left.line === right.line && left.column === right.column;
}

export function sameTextInputViewport(left: TextInputViewport, right: TextInputViewport): boolean {
  return (
    left.topLine === right.topLine &&
    left.leftColumn === right.leftColumn &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function isValidTextInputViewportSize(size: TextInputViewportSize): boolean {
  return (
    isFiniteInteger(size.width) &&
    isFiniteInteger(size.height) &&
    size.width >= 1 &&
    size.height >= 1 &&
    size.width <= MAX_TEXT_INPUT_VIEWPORT_DIMENSION &&
    size.height <= MAX_TEXT_INPUT_VIEWPORT_DIMENSION
  );
}
