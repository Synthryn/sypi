import {
  lineColumn,
  lineIndexAt,
  lineRanges,
  type TextLineRange,
} from "./text-input-navigation.ts";
import { isFiniteInteger } from "./shared.ts";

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
  readonly width: number;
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
    caret.column < viewport.leftColumn
      ? caret.column
      : caret.column >= viewport.leftColumn + viewport.width
        ? caret.column - viewport.width + 1
        : viewport.leftColumn;
  return Object.freeze({ ...viewport, topLine, leftColumn });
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
): TextInputCaret {
  const lines = lineRanges(value);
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
