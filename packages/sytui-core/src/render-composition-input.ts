import { type SceneNode } from "@sytui/spec";

import { type CellFrameCursorInput, type CellFrameSpanInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { renderWrappedText } from "./render-layout.ts";
import { inputLineBreakLength, inputLineRanges } from "./input-line-break.ts";
import { createInputDisplayOffsetMap } from "./render-composition-input-offsets.ts";
import {
  inputLineIndexAt,
  renderExplicitMultilineWindow,
  type InputLineRange,
} from "./render-composition-input-viewport.ts";
import { segmentUnicode, type UnicodeProfileId, type UnicodeSpan } from "./unicode.ts";
import { inputDisplayText } from "./render-shared.ts";

/** Explicit logical scrolling supplied by a text-input controller. */
export interface InputViewportSelection {
  /** First logical line visible in the editor. */
  readonly topLine: number;
  /** First grapheme column visible on each logical line. */
  readonly leftColumn: number;
}

/** Logical input offsets used to place the terminal caret without changing the scene contract. */
export interface InputCursorSelection {
  /** UTF-16 insertion point; selection bounds also paint the selected range. */
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  /** Controller-owned logical viewport offsets for multiline inputs. */
  readonly viewport?: InputViewportSelection;
}

interface InputRenderedSpan {
  readonly row: number;
  readonly startColumn: number;
  readonly width: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

/**
 * Derive a CellFrame cursor from an input's logical value and layout placement.
 * Source offsets are UTF-16 offsets, while the rendered spans carry terminal
 * cell widths, so this is the single boundary between editing state and cell
 * geometry.  The caller supplies the focused node's placement; hidden or
 * unfocused inputs never receive a cursor.
 */
export function deriveInputCursor(
  node: SceneNode,
  placement: LayoutResult["placements"][number],
  profile: UnicodeProfileId,
  selection: InputCursorSelection | null | undefined,
  viewport: LayoutViewport,
  composedSpans?: readonly CellFrameSpanInput[],
): CellFrameCursorInput | null {
  if (node.props.kind !== "input") return null;
  const visible = placement.clippedRect;
  if (
    visible === null ||
    visible.width < 1 ||
    visible.height < 1 ||
    placement.rect.width < 1 ||
    placement.rect.height < 1
  ) {
    return null;
  }

  const value = node.props.value;
  const requestedOffset = inputCaretOffset(selection, value.length);
  const renderColumns = inputWindowColumns(placement.rect, visible);
  const renderRows = inputWindowRows(placement.rect, visible);
  const multilineWindow = node.props.multiline
    ? resolveMultilineInputWindow(
        inputDisplayText(node),
        value,
        renderColumns,
        renderRows,
        profile,
        selection,
        node.id,
        node.id,
      )
    : null;
  const spans = cursorSpans({
    composedSpans,
    multilineWindow,
    node,
    placement,
    profile,
    renderColumns,
    renderRows,
    selection,
  });
  const offset = snapCaretOffset(requestedOffset, spans);
  const coordinates = resolveInputCursorCoordinates({
    display: inputDisplayText(node),
    multiline: node.props.multiline,
    multilineWindow,
    offset,
    placement,
    renderRows,
    selection,
    spans,
    value,
    visible,
  });
  if (coordinates === null) return null;

  return Object.freeze({
    column: clamp(
      coordinates.column,
      visible.x,
      Math.min(viewport.columns - 1, visible.x + visible.width - 1),
    ),
    row: clamp(
      coordinates.row,
      visible.y,
      Math.min(viewport.rows - 1, visible.y + visible.height - 1),
    ),
    shape: "bar",
    visible: true,
  });
}

interface InputCursorCoordinates {
  readonly column: number;
  readonly row: number;
}

function resolveInputCursorCoordinates(input: {
  readonly display: string;
  readonly multiline: boolean;
  readonly multilineWindow: MultilineRenderWindow | null;
  readonly offset: number;
  readonly placement: LayoutResult["placements"][number];
  readonly renderRows: number;
  readonly selection: InputCursorSelection | null | undefined;
  readonly spans: readonly InputRenderedSpan[];
  readonly value: string;
  readonly visible: NonNullable<LayoutResult["placements"][number]["clippedRect"]>;
}): InputCursorCoordinates | null {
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
  const column = multilineFallback?.column ?? geometry.column;
  if (
    input.multiline &&
    !isCaretVisibleInExplicitViewport(
      input.display,
      input.offset,
      input.selection,
      input.renderRows,
      input.spans,
      column,
      input.visible,
      input.placement,
    )
  ) {
    return null;
  }

  const last = input.spans.at(-1);
  const endsAtLineBoundary =
    last !== undefined &&
    last.sourceEnd === input.value.length &&
    last.startColumn + last.width >= input.visible.width;
  const precedingEnd =
    multilineFallback === null
      ? (geometry.preceding?.sourceEnd ?? 0)
      : (input.multilineWindow?.startOffset ?? 0);
  const hardBreaksBeforeCaret = inputHardBreaksBeforeCaret(
    input.multiline,
    input.value,
    precedingEnd,
    input.offset,
  );
  const extraRows = extraCursorRows({
    endsAtLineBoundary,
    hardBreaksBeforeCaret,
    multiline: input.multiline,
    offset: input.offset,
    selection: input.selection,
    value: input.value,
  });
  if (multilineFallback !== null || input.selection?.viewport !== undefined) {
    return Object.freeze({ column, row });
  }
  const adjusted = adjustInputCursorForBreaks({
    column,
    extraRows,
    following: geometry.following,
    hardBreaksBeforeCaret,
    multiline: input.multiline,
    offset: input.offset,
    row,
    valueLength: input.value.length,
    placement: input.placement,
    preceding: geometry.preceding,
  });
  return Object.freeze(adjusted);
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

function isCaretVisibleInExplicitViewport(
  display: string,
  offset: number,
  selection: InputCursorSelection | null | undefined,
  rows: number,
  spans: readonly InputRenderedSpan[],
  column: number,
  visible: NonNullable<LayoutResult["placements"][number]["clippedRect"]>,
  placement: LayoutResult["placements"][number],
): boolean {
  const viewport = selection?.viewport;
  if (viewport === undefined) return true;
  const lines = inputLineRanges(display);
  const topLine = Math.min(Math.max(0, viewport.topLine), Math.max(0, lines.length - rows));
  const line = inputLineIndexAt(lines, Math.min(offset, display.length));
  if (line < topLine || line >= topLine + rows) return false;
  const physicalRow = placement.rect.y + line - topLine;
  if (physicalRow < visible.y || physicalRow >= visible.y + visible.height) return false;
  const range = lines[line];
  if (range === undefined) return false;
  if (range.start === range.end) {
    return viewport.leftColumn === 0 && column >= visible.x && column < visible.x + visible.width;
  }
  if (
    !spans.some(
      (span) =>
        span.sourceStart <= offset &&
        span.sourceEnd >= offset &&
        span.sourceStart >= range.start &&
        span.sourceEnd <= range.end,
    )
  ) {
    return false;
  }
  return column >= visible.x && column < visible.x + visible.width;
}

function cursorSpans(input: {
  readonly composedSpans: readonly CellFrameSpanInput[] | undefined;
  readonly multilineWindow: MultilineRenderWindow | null;
  readonly node: SceneNode;
  readonly placement: LayoutResult["placements"][number];
  readonly profile: UnicodeProfileId;
  readonly renderColumns: number;
  readonly renderRows: number;
  readonly selection: InputCursorSelection | null | undefined;
}): readonly InputRenderedSpan[] {
  const {
    composedSpans,
    multilineWindow,
    node,
    placement,
    profile,
    renderColumns,
    renderRows,
    selection,
  } = input;
  if (composedSpans === undefined) {
    return (
      multilineWindow?.spans ??
      renderInputText(node, renderColumns, renderRows, profile, selection, node.id) ??
      []
    );
  }
  return composedSpans
    .filter(
      (
        span,
      ): span is CellFrameSpanInput & {
        readonly sourceStart: number;
        readonly sourceEnd: number;
      } => span.semanticOwner === node.id && span.sourceStart !== null && span.sourceEnd !== null,
    )
    .map((span) => ({
      row: span.row - placement.rect.y,
      startColumn: span.startColumn - placement.rect.x,
      width: span.width,
      sourceEnd: span.sourceEnd,
      sourceStart: span.sourceStart,
    }));
}

interface InputCursorGeometry {
  readonly row: number;
  readonly column: number;
  readonly preceding: InputRenderedSpan | undefined;
  readonly following: InputRenderedSpan | undefined;
}

function locateInputCursor(
  spans: readonly InputRenderedSpan[],
  offset: number,
  placement: LayoutResult["placements"][number],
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
  placement: LayoutResult["placements"][number],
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

interface InputCursorBreakAdjustment {
  readonly column: number;
  readonly extraRows: number;
  readonly following: InputRenderedSpan | undefined;
  readonly hardBreaksBeforeCaret: number;
  readonly multiline: boolean;
  readonly offset: number;
  readonly row: number;
  readonly valueLength: number;
  readonly placement: LayoutResult["placements"][number];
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

export function renderInputText(
  node: SceneNode,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  selection: InputCursorSelection | null | undefined,
  hitOwner: string | null,
): readonly UnicodeSpan[] | null {
  if (node.props.kind !== "input") return null;
  const value = node.props.value;
  const display = inputDisplayText(node);
  const renderedRows = Math.max(1, node.props.multiline ? rows : 1);
  if (node.props.multiline) {
    return renderMultilineInput(
      display,
      value,
      columns,
      renderedRows,
      profile,
      selection,
      node.id,
      hitOwner,
    );
  }
  if (value === "") {
    const rendered = renderWrappedText(display, columns, renderedRows, profile, node.id, hitOwner);
    return rendered.ok ? rendered.value : null;
  }
  const segmented = segmentUnicode({ profile, text: display });
  if (!segmented.ok) return null;
  const offsets = createInputDisplayOffsetMap(value, display);
  const offset = snapCaretOffset(
    offsets.displayOffsetAtSourceOffset(inputCaretOffset(selection, value.length)),
    segmented.value.clusters,
  );
  const window = inputWindow(display, columns, offset, segmented.value.clusters);
  const rendered = renderWrappedText(
    window.text,
    columns,
    renderedRows,
    profile,
    node.id,
    hitOwner,
    false,
  );
  if (!rendered.ok) return null;
  return Object.freeze(
    rendered.value.map((span) =>
      Object.freeze({
        ...span,
        sourceEnd: offsets.sourceOffsetAtDisplayOffset(span.sourceEnd + window.startOffset),
        sourceStart: offsets.sourceOffsetAtDisplayOffset(span.sourceStart + window.startOffset),
      }),
    ),
  );
}

interface MultilineRenderWindow {
  readonly spans: readonly UnicodeSpan[];
  readonly startOffset: number;
}

/**
 * Render only the editor window that contains the active caret.  Input
 * controllers keep a logical line viewport, while the core scene carries no
 * controller object; deriving the same reveal rule from the committed value
 * and caret keeps the frame and caret in lockstep after edits.
 */
function renderMultilineInput(
  display: string,
  value: string,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  selection: InputCursorSelection | null | undefined,
  semanticOwner: string,
  hitOwner: string | null,
): readonly UnicodeSpan[] | null {
  const rendered = resolveMultilineInputWindow(
    display,
    value,
    columns,
    rows,
    profile,
    selection,
    semanticOwner,
    hitOwner,
  );
  return rendered?.spans ?? null;
}

function resolveMultilineInputWindow(
  display: string,
  value: string,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  selection: InputCursorSelection | null | undefined,
  semanticOwner: string,
  hitOwner: string | null,
): MultilineRenderWindow | null {
  const lines = inputLineRanges(display);
  const requestedOffset = inputCaretOffset(selection, value.length);
  const offset = Math.min(requestedOffset, display.length);
  const lineIndex = inputLineIndexAt(lines, offset);
  const explicitViewport = inputViewportSelection(selection);
  const maxTopLine = Math.max(0, lines.length - rows);
  const topLine =
    explicitViewport === undefined
      ? Math.min(maxTopLine, lineIndex >= rows ? lineIndex - rows + 1 : 0)
      : Math.min(Math.max(0, explicitViewport.topLine), maxTopLine);
  const line = lines[topLine];
  const start = line?.start ?? 0;
  if (explicitViewport !== undefined) {
    const explicit = renderExplicitMultilineWindow(
      display,
      lines,
      topLine,
      explicitViewport.leftColumn,
      columns,
      rows,
      profile,
      semanticOwner,
      hitOwner,
    );
    return explicit === null ? null : Object.freeze({ spans: explicit, startOffset: start });
  }
  const initial = renderMultilineWindow(
    display,
    start,
    columns,
    rows,
    profile,
    semanticOwner,
    hitOwner,
  );
  if (initial === null) return null;
  if (hasCaretSpan(initial, offset)) {
    return Object.freeze({ spans: initial, startOffset: start });
  }

  // A single logical line can wrap past the fixed editor height.  Reveal its
  // tail rather than leaving the active caret below the clipped frame.
  const currentLine = lines[lineIndex];
  if (currentLine === undefined) return Object.freeze({ spans: initial, startOffset: start });
  if (currentLine.start === currentLine.end) {
    // An empty line has no source span to reveal.  Keep repeated trailing
    // blanks anchored at the bottom, but move past a wrapped predecessor when
    // the initial window consumed every visible row.
    const priorSpans = initial.filter((span) => span.sourceEnd <= currentLine.start);
    const lastPrior = priorSpans.at(-1);
    if (lastPrior === undefined || lastPrior.row < rows - 1) {
      return Object.freeze({ spans: initial, startOffset: start });
    }
    const emptyLine = renderMultilineWindow(
      display,
      currentLine.start < display.length ? currentLine.start + 1 : currentLine.start,
      columns,
      rows,
      profile,
      semanticOwner,
      hitOwner,
    );
    return emptyLine === null
      ? Object.freeze({ spans: initial, startOffset: start })
      : Object.freeze({ spans: emptyLine, startOffset: currentLine.start });
  }
  const tail = renderMultilineCaretTail(
    display,
    currentLine,
    offset,
    columns,
    rows,
    profile,
    semanticOwner,
    hitOwner,
  );
  return tail === null ? Object.freeze({ spans: initial, startOffset: start }) : tail;
}

function renderMultilineWindow(
  display: string,
  startOffset: number,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  semanticOwner: string,
  hitOwner: string | null,
): readonly UnicodeSpan[] | null {
  const rendered = renderWrappedText(
    display.slice(startOffset),
    columns,
    rows,
    profile,
    semanticOwner,
    hitOwner,
    true,
  );
  if (!rendered.ok) return null;
  return Object.freeze(
    rendered.value.map((span) =>
      Object.freeze({
        ...span,
        sourceEnd: span.sourceEnd + startOffset,
        sourceStart: span.sourceStart + startOffset,
      }),
    ),
  );
}

function renderMultilineCaretTail(
  display: string,
  line: InputLineRange,
  offset: number,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  semanticOwner: string,
  hitOwner: string | null,
): MultilineRenderWindow | null {
  const lineText = display.slice(line.start, line.end);
  const segmented = segmentUnicode({ profile, text: lineText });
  if (!segmented.ok || segmented.value.clusters.length === 0) return null;
  const relativeOffset = Math.max(0, Math.min(lineText.length, offset - line.start));
  const candidates = segmented.value.clusters
    .filter((cluster) => cluster.sourceStart <= relativeOffset)
    .map((cluster) => line.start + cluster.sourceStart);
  if (candidates.length === 0) return null;

  let lower = 0;
  let upper = candidates.length - 1;
  let best: MultilineRenderWindow | null = null;
  while (lower <= upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    const candidate = candidates[middle];
    if (candidate === undefined) break;
    const rendered = renderMultilineWindow(
      display,
      candidate,
      columns,
      rows,
      profile,
      semanticOwner,
      hitOwner,
    );
    if (rendered !== null && hasCaretSpan(rendered, offset)) {
      best = Object.freeze({ spans: rendered, startOffset: candidate });
      upper = middle - 1;
    } else {
      lower = middle + 1;
    }
  }
  return best;
}

function hasCaretSpan(
  spans: readonly Readonly<{ readonly sourceStart: number; readonly sourceEnd: number }>[],
  offset: number,
): boolean {
  return spans.some((span) => span.sourceStart <= offset && span.sourceEnd >= offset);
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

function inputWindow(
  value: string,
  columns: number,
  offset: number,
  clusters: readonly Readonly<{
    readonly sourceStart: number;
    readonly sourceEnd: number;
    readonly width: number;
  }>[],
): Readonly<{ readonly startOffset: number; readonly text: string }> {
  if (columns < 1 || clusters.length === 0) return Object.freeze({ startOffset: 0, text: value });
  const caretIndex = clusters.findIndex((cluster) => cluster.sourceEnd > offset);
  const prefixEnd = caretIndex < 0 ? clusters.length : caretIndex;
  let contentEnd = prefixEnd;
  const reservedWidth = Math.max(0, columns - 1);
  if (offset === value.length) {
    while (contentEnd > 0 && (clusters[contentEnd - 1]?.width ?? 0) > reservedWidth) {
      contentEnd -= 1;
    }
  }
  let prefixWidth = clusters
    .slice(0, contentEnd)
    .reduce((total, cluster) => total + cluster.width, 0);
  let startIndex = 0;
  while (startIndex < contentEnd && prefixWidth > reservedWidth) {
    prefixWidth -= clusters[startIndex]?.width ?? 0;
    startIndex += 1;
  }
  if (startIndex > contentEnd) startIndex = contentEnd;
  let endIndex = startIndex;
  let width = 0;
  while (endIndex < (offset === value.length ? contentEnd : clusters.length)) {
    const cluster = clusters[endIndex];
    if (cluster === undefined) break;
    if (width > 0 && width + cluster.width > columns) break;
    width += cluster.width;
    endIndex += 1;
  }
  const startOffset = clusters[startIndex]?.sourceStart ?? value.length;
  const endOffset = clusters[endIndex - 1]?.sourceEnd ?? startOffset;
  return Object.freeze({ startOffset, text: value.slice(startOffset, endOffset) });
}

function snapCaretOffset(
  requested: number,
  clusters: readonly Readonly<{ readonly sourceStart: number; readonly sourceEnd: number }>[],
): number {
  for (const cluster of clusters) {
    if (requested === cluster.sourceStart || requested === cluster.sourceEnd) return requested;
    if (requested > cluster.sourceStart && requested < cluster.sourceEnd) {
      const fromStart = requested - cluster.sourceStart;
      const fromEnd = cluster.sourceEnd - requested;
      return fromStart < fromEnd ? cluster.sourceStart : cluster.sourceEnd;
    }
  }
  return requested;
}

function inputCaretOffset(
  selection: InputCursorSelection | null | undefined,
  length: number,
): number {
  const cursor = validateOffset(selection?.cursor, "cursor", length);
  const start = validateOffset(selection?.selectionStart, "selectionStart", length);
  const end = validateOffset(selection?.selectionEnd, "selectionEnd", length);
  if (start !== undefined && end !== undefined && start > end) {
    throw new Error("input selection start must not exceed selection end");
  }
  if (cursor !== undefined && start !== undefined && cursor < start) {
    throw new Error("input cursor must be inside its selection range");
  }
  if (cursor !== undefined && end !== undefined && cursor > end) {
    throw new Error("input cursor must be inside its selection range");
  }
  return cursor ?? end ?? start ?? length;
}

export function inputSelectionRange(
  selection: InputCursorSelection | null | undefined,
  length: number,
): Readonly<{ readonly end: number; readonly start: number }> | null {
  const start = validateOffset(selection?.selectionStart, "selectionStart", length);
  const end = validateOffset(selection?.selectionEnd, "selectionEnd", length);
  if (start !== undefined && end !== undefined && start > end) {
    throw new Error("input selection start must not exceed selection end");
  }
  if (start === undefined || end === undefined || start === end) return null;
  return Object.freeze({ end, start });
}

function validateOffset(
  value: number | undefined,
  label: string,
  length: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0 || value > length) {
    throw new Error(`input ${label} must be a bounded UTF-16 offset`);
  }
  return value;
}

function inputViewportSelection(
  selection: InputCursorSelection | null | undefined,
): InputViewportSelection | undefined {
  const viewport = selection?.viewport;
  if (viewport === undefined) return undefined;
  if (viewport === null || typeof viewport !== "object") {
    throw new Error("input viewport must be a bounded object");
  }
  const topLine = validateViewportOffset(viewport.topLine, "viewport.topLine");
  const leftColumn = validateViewportOffset(viewport.leftColumn, "viewport.leftColumn");
  return Object.freeze({ leftColumn, topLine });
}

function validateViewportOffset(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`input ${label} must be a bounded non-negative integer`);
  }
  return value;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function inputWindowColumns(
  logicalRect: Readonly<{ readonly x: number; readonly width: number }>,
  clippedRect: Readonly<{ readonly x: number; readonly width: number }>,
): number {
  // Preserve the input's logical window when an ancestor clips its left edge;
  // sizing it to the clip would shift the window and discard visible cells.
  return clippedRect.x > logicalRect.x ? logicalRect.width : clippedRect.width;
}

function inputWindowRows(
  logicalRect: Readonly<{ readonly y: number; readonly height: number }>,
  clippedRect: Readonly<{ readonly y: number; readonly height: number }>,
): number {
  // Preserve the input's logical window when an ancestor clips its top edge;
  // sizing it to the clip would shift rows and hide the visible tail.
  return clippedRect.y > logicalRect.y ? logicalRect.height : clippedRect.height;
}
