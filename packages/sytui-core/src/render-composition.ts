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
  const spans =
    composedSpans === undefined
      ? (renderInputText(
          node,
          inputWindowColumns(placement.rect, visible),
          Math.min(placement.rect.height, visible.height),
          profile,
          selection,
          node.id,
        )?.map((span) => ({ ...span, row: span.row, startColumn: span.startColumn })) ?? [])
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
            ...span,
            row: span.row - placement.rect.y,
            startColumn: span.startColumn - placement.rect.x,
          }));
  const offset = snapCaretOffset(requestedOffset, spans);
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

  const last = spans.at(-1);
  const endsAtLineBoundary =
    last !== undefined &&
    last.sourceEnd === value.length &&
    last.startColumn + last.width >= visible.width;
  const trailingHardBreak = value.endsWith("\n") || value.endsWith("\r");
  if (
    offset === value.length &&
    last !== undefined &&
    (endsAtLineBoundary || trailingHardBreak) &&
    row < placement.rect.y + placement.rect.height - 1
  ) {
    row += 1;
    column = placement.rect.x;
  }

  return Object.freeze({
    column: clamp(column, visible.x, Math.min(viewport.columns - 1, visible.x + visible.width - 1)),
    row: clamp(row, visible.y, Math.min(viewport.rows - 1, visible.y + visible.height - 1)),
    shape: "bar",
    visible: true,
  });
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
  if (node.props.multiline || value === "") {
    const rendered = renderWrappedText(
      display,
      columns,
      renderedRows,
      profile,
      node.id,
      hitOwner,
      node.props.multiline,
    );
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
