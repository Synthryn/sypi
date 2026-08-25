import { inputLineBreakLength, inputLineRanges } from "./input-line-break.ts";
import { type LayoutResult } from "./layout.ts";
import { type InputCursorSelection } from "./render-composition-input.ts";
import { inputLineIndexAt } from "./render-composition-input-viewport.ts";

export interface InputRenderedSpan {
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

interface InputCursorCoordinates {
  readonly column: number;
  readonly row: number;
}

interface InputCursorGeometry {
  readonly row: number;
  readonly column: number;
  readonly preceding: InputRenderedSpan | undefined;
  readonly following: InputRenderedSpan | undefined;
}

interface InputCursorBase extends InputCursorGeometry {
  readonly multilineFallback: Readonly<{ readonly column: number; readonly row: number }> | null;
}

type InputVisibleRect = NonNullable<LayoutResult["placements"][number]["clippedRect"]>;
type InputPlacement = LayoutResult["placements"][number];

export function resolveInputCursorCoordinates(input: {
  readonly display: string;
  readonly multiline: boolean;
  readonly multilineWindow: Readonly<{ readonly startOffset: number }> | null;
  readonly offset: number;
  readonly placement: InputPlacement;
  readonly renderRows: number;
  readonly selection: InputCursorSelection | null | undefined;
  readonly spans: readonly InputRenderedSpan[];
  readonly value: string;
  readonly visible: InputVisibleRect;
}): InputCursorCoordinates | null {
  const base = locateInputCursorBase(input);
  if (!isCaretVisibleInExplicitViewport(input, base.column)) return null;
  // A narrow single-line window can omit a wide tail while still retaining a
  // preceding span. Do not place the caret after that span: it would visually
  // report an insertion point before content that is actually still hidden.
  if (
    !input.multiline &&
    input.spans.length > 0 &&
    !hasInputCaretBoundary(input.spans, input.offset)
  ) {
    return null;
  }
  if (!isInputCursorWithinVisibleRect(base.row, base.column, input.visible)) return null;

  const hardBreaksBeforeCaret = inputHardBreaksBeforeCaret(
    input.multiline,
    input.value,
    base.multilineFallback === null
      ? (base.preceding?.sourceEnd ?? 0)
      : (input.multilineWindow?.startOffset ?? 0),
    input.offset,
  );
  const extraRows = extraCursorRows({
    endsAtLineBoundary: endsAtInputLineBoundary(input),
    hardBreaksBeforeCaret,
    multiline: input.multiline,
    offset: input.offset,
    selection: input.selection,
    value: input.value,
  });
  if (base.multilineFallback !== null || input.selection?.viewport !== undefined) {
    return Object.freeze({ column: base.column, row: base.row });
  }

  const adjusted = adjustInputCursorForBreaks({
    column: base.column,
    extraRows,
    following: base.following,
    hardBreaksBeforeCaret,
    multiline: input.multiline,
    offset: input.offset,
    row: base.row,
    valueLength: input.value.length,
    placement: input.placement,
    preceding: base.preceding,
  });
  return isInputCursorWithinVisibleRect(adjusted.row, adjusted.column, input.visible)
    ? Object.freeze(adjusted)
    : null;
}

function locateInputCursorBase(input: {
  readonly display: string;
  readonly multiline: boolean;
  readonly multilineWindow: Readonly<{ readonly startOffset: number }> | null;
  readonly offset: number;
  readonly placement: InputPlacement;
  readonly spans: readonly InputRenderedSpan[];
  readonly selection: InputCursorSelection | null | undefined;
  readonly value: string;
  readonly visible: InputVisibleRect;
}): InputCursorBase {
  const geometry = locateInputCursor(input.spans, input.offset, input.placement);
  const multilineFallback =
    input.multiline && input.multilineWindow !== null && !hasCaretSpan(input.spans, input.offset)
      ? locateMultilineEmptyCursor(
          input.display,
          input.offset,
          input.multilineWindow.startOffset,
          input.spans,
          input.placement,
        )
      : null;
  const row = multilineFallback?.row ?? geometry.row;
  const rawColumn = multilineFallback?.column ?? geometry.column;
  const column = shouldReserveTerminalEdge(input, rawColumn) ? rawColumn - 1 : rawColumn;
  return Object.freeze({
    column,
    following: geometry.following,
    multilineFallback,
    preceding: geometry.preceding,
    row,
  });
}

function shouldReserveTerminalEdge(
  input: {
    readonly multiline: boolean;
    readonly multilineWindow: Readonly<{ readonly startOffset: number }> | null;
    readonly offset: number;
    readonly selection: InputCursorSelection | null | undefined;
    readonly spans: readonly InputRenderedSpan[];
    readonly value: string;
    readonly visible: InputVisibleRect;
  },
  rawColumn: number,
): boolean {
  return (
    input.multiline &&
    input.multilineWindow !== null &&
    input.selection?.viewport === undefined &&
    input.offset === input.value.length &&
    rawColumn === input.visible.x + input.visible.width &&
    input.spans.at(-1)?.sourceEnd === input.value.length
  );
}

function isCaretVisibleInExplicitViewport(
  input: {
    readonly display: string;
    readonly multiline: boolean;
    readonly offset: number;
    readonly renderRows: number;
    readonly selection: InputCursorSelection | null | undefined;
    readonly spans: readonly InputRenderedSpan[];
    readonly placement: InputPlacement;
    readonly visible: InputVisibleRect;
  },
  column: number,
): boolean {
  if (!input.multiline) return true;
  const viewport = input.selection?.viewport;
  if (viewport === undefined) return true;
  const lines = inputLineRanges(input.display);
  const topLine = Math.min(
    Math.max(0, viewport.topLine),
    Math.max(0, lines.length - input.renderRows),
  );
  const line = inputLineIndexAt(lines, Math.min(input.offset, input.display.length));
  if (line < topLine || line >= topLine + input.renderRows) return false;
  const physicalRow = input.placement.rect.y + line - topLine;
  if (physicalRow < input.visible.y || physicalRow >= input.visible.y + input.visible.height)
    return false;
  const range = lines[line];
  if (range === undefined) return false;
  if (range.start === range.end) {
    return viewport.leftColumn === 0 && isColumnWithinVisibleRect(column, input.visible);
  }
  if (
    !input.spans.some(
      (span) =>
        span.sourceStart <= input.offset &&
        span.sourceEnd >= input.offset &&
        span.sourceStart >= range.start &&
        span.sourceEnd <= range.end,
    )
  ) {
    return false;
  }
  return isColumnWithinVisibleRect(column, input.visible);
}

function isInputCursorWithinVisibleRect(
  row: number,
  column: number,
  visible: InputVisibleRect,
): boolean {
  return isRowWithinVisibleRect(row, visible) && isColumnWithinVisibleRect(column, visible);
}

function isRowWithinVisibleRect(row: number, visible: InputVisibleRect): boolean {
  return row >= visible.y && row < visible.y + visible.height;
}

function isColumnWithinVisibleRect(column: number, visible: InputVisibleRect): boolean {
  return column >= visible.x && column < visible.x + visible.width;
}

function endsAtInputLineBoundary(input: {
  readonly spans: readonly InputRenderedSpan[];
  readonly value: string;
  readonly visible: InputVisibleRect;
}): boolean {
  const last = input.spans.at(-1);
  return (
    last !== undefined &&
    last.sourceEnd === input.value.length &&
    last.startColumn + last.width >= input.visible.width
  );
}

function locateInputCursor(
  spans: readonly InputRenderedSpan[],
  offset: number,
  placement: InputPlacement,
): InputCursorGeometry {
  const preceding = spans.filter((span) => span.sourceEnd <= offset).at(-1);
  const following = spans.find((span) => span.sourceStart >= offset);
  let row = placement.rect.y;
  let column = placement.rect.x;
  if (following !== undefined && following.sourceStart === offset) {
    row = placement.rect.y + following.row;
    column = placement.rect.x + following.startColumn;
  } else if (following !== undefined && preceding === undefined) {
    row = placement.rect.y + following.row;
    column = placement.rect.x + following.startColumn;
  } else if (
    following !== undefined &&
    preceding !== undefined &&
    following.row > preceding.row &&
    preceding.sourceEnd < offset
  ) {
    row = placement.rect.y + following.row;
    column = placement.rect.x + following.startColumn;
  } else if (preceding !== undefined) {
    row = placement.rect.y + preceding.row;
    column = placement.rect.x + preceding.startColumn + preceding.width;
  } else if (following !== undefined) {
    row = placement.rect.y + following.row;
    column = placement.rect.x + following.startColumn;
  }
  return Object.freeze({ column, following, preceding, row });
}

function locateMultilineEmptyCursor(
  display: string,
  offset: number,
  startOffset: number,
  spans: readonly InputRenderedSpan[],
  placement: InputPlacement,
): Readonly<{ readonly column: number; readonly row: number }> {
  const following = spans.find((span) => span.sourceStart > offset);
  if (following !== undefined) {
    const breaksToFollowing = countInputHardBreaks(display.slice(offset, following.sourceStart));
    if (breaksToFollowing > 0) {
      return Object.freeze({
        column: placement.rect.x,
        row: placement.rect.y + Math.max(0, following.row - breaksToFollowing),
      });
    }
  }
  return Object.freeze({
    column: placement.rect.x,
    row: placement.rect.y + countInputHardBreaks(display.slice(startOffset, offset)),
  });
}

function extraCursorRows(input: {
  readonly endsAtLineBoundary: boolean;
  readonly hardBreaksBeforeCaret: number;
  readonly multiline: boolean;
  readonly offset: number;
  readonly selection: InputCursorSelection | null | undefined;
  readonly value: string;
}): number {
  if (input.selection?.viewport !== undefined) return 0;
  const trailingHardBreaks = input.offset === input.value.length ? input.hardBreaksBeforeCaret : 0;
  if (input.multiline) return Math.max(input.endsAtLineBoundary ? 1 : 0, trailingHardBreaks);
  return input.endsAtLineBoundary || input.value.endsWith("\n") || input.value.endsWith("\r")
    ? 1
    : 0;
}

interface InputCursorBreakAdjustment {
  readonly column: number;
  readonly extraRows: number;
  readonly following: InputRenderedSpan | undefined;
  readonly hardBreaksBeforeCaret: number;
  readonly multiline: boolean;
  readonly offset: number;
  readonly row: number;
  readonly valueLength: number;
  readonly placement: InputPlacement;
  readonly preceding: InputRenderedSpan | undefined;
}

function adjustInputCursorForBreaks(
  input: InputCursorBreakAdjustment,
): Readonly<{ readonly row: number; readonly column: number }> {
  let row = input.row;
  let column = input.column;
  if (input.multiline && input.following === undefined && input.hardBreaksBeforeCaret > 0) {
    row += input.hardBreaksBeforeCaret;
    column = input.placement.rect.x;
  }
  if (
    input.offset === input.valueLength &&
    input.preceding !== undefined &&
    input.extraRows > 0 &&
    (!input.multiline || input.hardBreaksBeforeCaret === 0) &&
    row < input.placement.rect.y + input.placement.rect.height - 1
  ) {
    row += input.extraRows;
    column = input.placement.rect.x;
  }
  return Object.freeze({ column, row });
}

function inputHardBreaksBeforeCaret(
  multiline: boolean,
  value: string,
  start: number,
  offset: number,
): number {
  return multiline ? countInputHardBreaks(value.slice(start, offset)) : 0;
}

function countInputHardBreaks(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    const breakLength = inputLineBreakLength(value, index);
    if (breakLength === 0) continue;
    count += 1;
    index += breakLength - 1;
  }
  return count;
}

function hasCaretSpan(
  spans: readonly Readonly<{ readonly sourceStart: number; readonly sourceEnd: number }>[],
  offset: number,
): boolean {
  return spans.some((span) => span.sourceStart <= offset && span.sourceEnd >= offset);
}

function hasInputCaretBoundary(spans: readonly InputRenderedSpan[], offset: number): boolean {
  return spans.some((span) => span.sourceStart === offset || span.sourceEnd === offset);
}
