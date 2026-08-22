import { type CellStyleRecord, type PaintStyle, type SceneNode } from "@sytui/spec";

import { type CellFrameCursorInput, type CellFrameSpanInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { visualLayerRank, type VisualLayer } from "./interaction.ts";
import { layerForNode, renderWrappedText } from "./render-layout.ts";
import { segmentUnicode, type UnicodeProfileId, type UnicodeSpan } from "./unicode.ts";
import { displayTextForNode, inputDisplayText } from "./render-shared.ts";
import {
  createStyleColorLoweringCache,
  resolveThemePaint,
  type ResolvedStyleEnvironment,
  type StyleColorLoweringCache,
} from "./style-theme.ts";
import type { ResolvedTheme } from "./style.ts";

/** Logical input offsets used to place the terminal caret without changing the scene contract. */
export interface InputCursorSelection {
  /** UTF-16 insertion point; selection bounds only choose the active endpoint. */
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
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
  const spans: readonly InputRenderedSpan[] =
    composedSpans === undefined
      ? (renderInputText(
          node,
          inputWindowColumns(placement.rect, visible),
          Math.min(placement.rect.height, visible.height),
          profile,
          selection,
          node.id,
        ) ?? [])
      : composedSpans
          .filter(
            (
              span,
            ): span is CellFrameSpanInput & {
              readonly sourceStart: number;
              readonly sourceEnd: number;
            } =>
              span.semanticOwner === node.id &&
              span.sourceStart !== null &&
              span.sourceEnd !== null,
          )
          .map((span) => ({
            row: span.row - placement.rect.y,
            startColumn: span.startColumn - placement.rect.x,
            width: span.width,
            sourceEnd: span.sourceEnd,
            sourceStart: span.sourceStart,
          }));
  const offset = snapCaretOffset(requestedOffset, spans);
  const geometry = locateInputCursor(spans, offset, placement);
  const preceding = geometry.preceding;
  const following = geometry.following;
  let row = geometry.row;
  let column = geometry.column;

  const last = spans.at(-1);
  const endsAtLineBoundary =
    last !== undefined &&
    last.sourceEnd === value.length &&
    last.startColumn + last.width >= visible.width;
  const precedingEnd = preceding?.sourceEnd ?? 0;
  const hardBreaksBeforeCaret = inputHardBreaksBeforeCaret(
    node.props.multiline,
    value,
    precedingEnd,
    offset,
  );
  const trailingHardBreaks = offset === value.length ? hardBreaksBeforeCaret : 0;
  const extraRows = node.props.multiline
    ? Math.max(endsAtLineBoundary ? 1 : 0, trailingHardBreaks)
    : endsAtLineBoundary || value.endsWith("\n") || value.endsWith("\r")
      ? 1
      : 0;
  const adjusted = adjustInputCursorForBreaks({
    column,
    extraRows,
    following,
    hardBreaksBeforeCaret,
    multiline: node.props.multiline,
    offset,
    row,
    valueLength: value.length,
    placement,
    preceding,
  });
  row = adjusted.row;
  column = adjusted.column;

  return Object.freeze({
    column: clamp(column, visible.x, Math.min(viewport.columns - 1, visible.x + visible.width - 1)),
    row: clamp(row, visible.y, Math.min(viewport.rows - 1, visible.y + visible.height - 1)),
    shape: "bar",
    visible: true,
  });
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
  } else if (following !== undefined && preceding !== undefined && following.row > preceding.row) {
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

function renderInputText(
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
  const offset = snapCaretOffset(
    inputCaretOffset(selection, value.length),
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
        sourceEnd: span.sourceEnd + window.startOffset,
        sourceStart: span.sourceStart + window.startOffset,
      }),
    ),
  );
}

interface InputLineRange {
  readonly start: number;
  readonly end: number;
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
  const lines = inputLineRanges(display);
  const requestedOffset = inputCaretOffset(selection, value.length);
  const offset = Math.min(requestedOffset, display.length);
  const lineIndex = inputLineIndexAt(lines, offset);
  const maxTopLine = Math.max(0, lines.length - rows);
  const topLine = Math.min(maxTopLine, lineIndex >= rows ? lineIndex - rows + 1 : 0);
  const start = lines[topLine]?.start ?? 0;
  const initial = renderMultilineWindow(
    display,
    start,
    columns,
    rows,
    profile,
    semanticOwner,
    hitOwner,
  );
  if (initial === null || hasCaretSpan(initial, offset)) return initial;

  // A single logical line can wrap past the fixed editor height.  Reveal its
  // tail rather than leaving the active caret below the clipped frame.
  const currentLine = lines[lineIndex];
  if (currentLine === undefined || currentLine.start === currentLine.end) return initial;
  return renderMultilineCaretTail(
    display,
    currentLine,
    offset,
    columns,
    rows,
    profile,
    semanticOwner,
    hitOwner,
  );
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
): readonly UnicodeSpan[] | null {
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
  let best: readonly UnicodeSpan[] | null = null;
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
      best = rendered;
      upper = middle - 1;
    } else {
      lower = middle + 1;
    }
  }
  return best;
}

function hasCaretSpan(spans: readonly UnicodeSpan[], offset: number): boolean {
  return spans.some((span) => span.sourceStart <= offset && span.sourceEnd >= offset);
}

function inputLineRanges(value: string): readonly InputLineRange[] {
  const lines: InputLineRange[] = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== "\n") continue;
    lines.push(Object.freeze({ end: index, start }));
    start = index + 1;
  }
  lines.push(Object.freeze({ end: value.length, start }));
  return Object.freeze(lines);
}

function inputLineIndexAt(lines: readonly InputLineRange[], offset: number): number {
  let lower = 0;
  let upper = lines.length;
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    const line = lines[middle];
    if (line === undefined || line.start > offset) upper = middle;
    else lower = middle + 1;
  }
  return Math.max(0, lower - 1);
}

function countInputHardBreaks(value: string): number {
  let count = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\r") {
      count += 1;
      if (value[index + 1] === "\n") index += 1;
    } else if (character === "\n") {
      count += 1;
    }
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

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function spanFits(
  width: number,
  row: number,
  column: number,
  viewport: LayoutViewport,
  occupied: ReadonlySet<string>,
): boolean {
  if (row < 0 || row >= viewport.rows || column < 0 || column + width > viewport.columns) {
    return false;
  }
  for (let offset = 0; offset < width; offset += 1) {
    const key = cellKey(row, column + offset);
    if (occupied.has(key)) return false;
  }
  return true;
}

function markOccupied(width: number, row: number, column: number, occupied: Set<string>): void {
  for (let offset = 0; offset < width; offset += 1) {
    occupied.add(cellKey(row, column + offset));
  }
}

function cellKey(row: number, column: number): string {
  return `${row}:${column}`;
}

interface StyleCollectionCache {
  readonly colors: StyleColorLoweringCache;
  readonly paints: ReadonlyMap<string, PaintStyle>;
}

const styleCollectionCaches = new WeakMap<object, StyleCollectionCache>();

export function collectStyles(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
): Readonly<{
  readonly records: readonly CellStyleRecord[];
  readonly ids: ReadonlyMap<string, string>;
}> {
  const records: CellStyleRecord[] = [];
  const ids = new Map<string, string>();
  const colors = createStyleColorLoweringCache();
  const paints = new Map<string, PaintStyle>();
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (node === undefined) continue;
    const paint = resolveThemePaint(node.style.paint, environment, theme, colors);
    paints.set(node.id, paint);
    if (displayTextForNode(node, environment, theme) === "" && paint.background === "default") {
      continue;
    }
    const key = JSON.stringify([paint.foreground, paint.background, paint.emphasis]);
    if (ids.has(key)) continue;
    const id = `style:${records.length}`;
    ids.set(key, id);
    records.push({
      attributes: Object.freeze([...paint.emphasis]),
      background: paint.background,
      foreground: paint.foreground,
      id,
    });
  }
  styleCollectionCaches.set(ids, { colors, paints });
  return Object.freeze({ ids, records: Object.freeze(records) });
}

export function composeSceneSpans(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  styleIds: ReadonlyMap<string, string>,
  layers: ReadonlyMap<string, VisualLayer>,
  hitOwners: ReadonlyMap<string, string | null>,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  focusedNodeId: string | bigint | null,
  inputSelection: InputCursorSelection | null | undefined,
): readonly CellFrameSpanInput[] {
  const occupied = new Set<string>();
  const spans: CellFrameSpanInput[] = [];
  const styleCache = styleCollectionCaches.get(styleIds);
  const placements = layout.placements.toSorted((left, right) => {
    const leftLayer = visualLayerRank(layerForNode(nodes.get(left.id), layers));
    const rightLayer = visualLayerRank(layerForNode(nodes.get(right.id), layers));
    return rightLayer - leftLayer || right.sourceOrder - left.sourceOrder;
  });
  for (const placement of placements) {
    const node = nodes.get(placement.id);
    const logicalRect = placement.rect;
    const clippedRect = placement.clippedRect;
    if (
      node === undefined ||
      clippedRect === null ||
      logicalRect.width < 1 ||
      logicalRect.height < 1 ||
      clippedRect.width < 1 ||
      clippedRect.height < 1
    )
      continue;
    const text = displayTextForNode(node, environment, theme);
    const paint =
      styleCache?.paints.get(node.id) ??
      resolveThemePaint(node.style.paint, environment, theme, styleCache?.colors);
    if (text === "" && paint.background === "default") continue;
    const styleKey = JSON.stringify([paint.foreground, paint.background, paint.emphasis]);
    const style = styleIds.get(styleKey);
    if (style === undefined) throw new Error(`style record ${styleKey} is missing`);
    if (text !== "") {
      const rendered =
        node.props.kind === "input"
          ? renderInputText(
              node,
              inputWindowColumns(logicalRect, clippedRect),
              Math.min(logicalRect.height, clippedRect.height),
              profile,
              node.id === String(focusedNodeId) ? inputSelection : undefined,
              hitOwners.get(node.id) ?? null,
            )
          : (() => {
              const result = renderWrappedText(
                text,
                logicalRect.width,
                logicalRect.height,
                profile,
                node.id,
                hitOwners.get(node.id) ?? null,
              );
              if (!result.ok) throw new Error(`text rendering failed: ${result.error.code}`);
              return result.value;
            })();
      if (rendered === null) throw new Error("input text rendering failed");
      for (const span of rendered) {
        const row = logicalRect.y + span.row;
        const startColumn = logicalRect.x + span.startColumn;
        if (!spanWithinRect(row, startColumn, span.width, clippedRect)) continue;
        if (!spanFits(span.width, row, startColumn, viewport, occupied)) continue;
        spans.push({
          hitOwner: span.hitOwner,
          id: `${node.id}:${spans.length}`,
          linkId: null,
          row,
          semanticOwner: span.semanticOwner,
          sourceEnd: span.sourceEnd,
          sourceStart: span.sourceStart,
          startColumn,
          styleId: style,
          text: span.text,
          width: span.width,
        });
        markOccupied(span.width, row, startColumn, occupied);
      }
    }
    if (paint.background !== "default") {
      spans.push(...composeBackgroundSpansForPlacement(placement, node, viewport, style, occupied));
    }
  }
  return Object.freeze(spans);
}

function inputWindowColumns(
  logicalRect: Readonly<{ readonly x: number; readonly width: number }>,
  clippedRect: Readonly<{ readonly x: number; readonly width: number }>,
): number {
  // Preserve the input's logical window when an ancestor clips its left edge;
  // sizing it to the clip would shift the window and discard visible cells.
  return clippedRect.x > logicalRect.x ? logicalRect.width : clippedRect.width;
}

function spanWithinRect(
  row: number,
  column: number,
  width: number,
  rect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>,
): boolean {
  return (
    row >= rect.y &&
    row < rect.y + rect.height &&
    column >= rect.x &&
    column + width <= rect.x + rect.width
  );
}

function composeBackgroundSpansForPlacement(
  placement: LayoutResult["placements"][number],
  node: SceneNode,
  viewport: LayoutViewport,
  style: string,
  occupied: Set<string>,
): readonly CellFrameSpanInput[] {
  const spans: CellFrameSpanInput[] = [];
  const rect = placement.clippedRect;
  if (rect === null) return Object.freeze(spans);
  for (let row = rect.y; row < rect.y + rect.height; row += 1) {
    let runStart: number | null = null;
    for (let column = rect.x; column <= rect.x + rect.width; column += 1) {
      const available =
        column < rect.x + rect.width &&
        column >= 0 &&
        row >= 0 &&
        row < viewport.rows &&
        column < viewport.columns &&
        !occupied.has(cellKey(row, column));
      if (available && runStart === null) runStart = column;
      if ((available && column < rect.x + rect.width) || runStart === null) continue;
      spans.push({
        hitOwner: null,
        id: `${node.id}:background:${spans.length}`,
        linkId: null,
        row,
        semanticOwner: node.id,
        sourceEnd: null,
        sourceStart: null,
        startColumn: runStart,
        styleId: style,
        text: " ".repeat(column - runStart),
        width: column - runStart,
      });
      for (let filled = runStart; filled < column; filled += 1) {
        occupied.add(cellKey(row, filled));
      }
      runStart = null;
    }
  }
  return Object.freeze(spans);
}
