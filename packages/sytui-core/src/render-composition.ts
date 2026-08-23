import { type CellFrameSpanInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { visualLayerRank, type VisualLayer } from "./interaction.ts";
import { layerForNode, renderWrappedText } from "./render-layout.ts";
import { displayTextForNode } from "./render-shared.ts";
import type { CustomSurfaceResolvedStyle, CustomSurfaceSnapshot } from "./custom-surface.ts";
import { inputLineRanges } from "./input-line-break.ts";
import { inputLineIndexAt } from "./render-composition-input-viewport.ts";
import {
  createStyleColorLoweringCache,
  resolveThemePaint,
  type ResolvedStyleEnvironment,
  type StyleColorLoweringCache,
} from "./style-theme.ts";
import type { ResolvedTheme } from "./style.ts";
import type { CellStyleRecord, PaintStyle, SceneNode } from "@sytui/spec";
import type { UnicodeProfileId } from "./unicode.ts";
import {
  inputSelectionRange,
  renderInputText,
  type InputCursorSelection,
} from "./render-composition-input.ts";

export { deriveInputCursor } from "./render-composition-input.ts";
export type { InputCursorSelection, InputViewportSelection } from "./render-composition-input.ts";

function paintStyleKey(paint: PaintStyle): string {
  return JSON.stringify([paint.foreground, paint.background, paint.emphasis]);
}

const SELECTION_EMPHASIS = ["inverse", "underline", "bold", "dim", "italic"] as const;

function selectionPaint(paint: PaintStyle): PaintStyle {
  const marker = SELECTION_EMPHASIS.find((attribute) => !paint.emphasis.includes(attribute));
  const emphasis =
    marker === undefined
      ? // StyleAttribute is a closed set; toggle inverse when every marker is authored so
        // monochrome selection cannot collapse into the unselected paint.
        paint.emphasis.filter((attribute) => attribute !== "inverse")
      : [...paint.emphasis, marker];
  return Object.freeze({
    ...paint,
    emphasis: Object.freeze(emphasis),
    background: "selection",
  });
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
  readonly selectionPaints: ReadonlyMap<string, PaintStyle>;
}

const styleCollectionCaches = new WeakMap<object, StyleCollectionCache>();

export function collectStyles(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  customSurfaces?: ReadonlyMap<string, CustomSurfaceSnapshot>,
): Readonly<{
  readonly records: readonly CellStyleRecord[];
  readonly ids: ReadonlyMap<string, string>;
}> {
  const records: CellStyleRecord[] = [];
  const ids = new Map<string, string>();
  const colors = createStyleColorLoweringCache();
  const paints = new Map<string, PaintStyle>();
  const selectionPaints = new Map<string, PaintStyle>();
  const addStyle = (key: string, paint: PaintStyle): void => {
    if (ids.has(key)) return;
    const id = `style:${records.length}`;
    ids.set(key, id);
    records.push({
      attributes: Object.freeze([...paint.emphasis]),
      background: paint.background,
      foreground: paint.foreground,
      id,
    });
  };
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (node === undefined) continue;
    const paint = resolveThemePaint(node.style.paint, environment, theme, colors);
    paints.set(node.id, paint);
    if (displayTextForNode(node, environment, theme) === "" && paint.background === "default") {
      continue;
    }
    const key = paintStyleKey(paint);
    addStyle(key, paint);
    if (node.props.kind !== "input") continue;
    const selectedPaint = resolveThemePaint(selectionPaint(paint), environment, theme, colors);
    selectionPaints.set(node.id, selectedPaint);
    addStyle(`selection:${key}`, selectedPaint);
  }
  for (const [nodeId, surface] of customSurfaces ?? []) {
    if (surface.status !== "rendered") continue;
    for (const entry of [...surface.cells, ...surface.runs]) {
      const paint = resolveCustomSurfacePaint(entry.style, environment, theme, colors);
      addStyle(paintStyleKey(paint), paint);
      paints.set(`${nodeId}:${paintStyleKey(paint)}`, paint);
    }
  }
  styleCollectionCaches.set(ids, { colors, paints, selectionPaints });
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
  customSurfaces?: ReadonlyMap<string, CustomSurfaceSnapshot>,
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
    const styleKey = paintStyleKey(paint);
    const style = styleIds.get(styleKey);
    if (style === undefined) throw new Error(`style record ${styleKey} is missing`);
    const selectionRange =
      node.props.kind === "input" && node.id === String(focusedNodeId)
        ? inputSelectionRange(inputSelection, node.props.value.length)
        : null;
    const selectionStyle =
      selectionRange === null ? style : (styleIds.get(`selection:${styleKey}`) ?? style);
    const customSurface =
      node.props.kind === "custom-surface" ? customSurfaces?.get(node.id) : undefined;
    if (customSurface?.status === "rendered") {
      composeCustomSurfaceSpans(
        customSurface,
        node,
        logicalRect,
        clippedRect,
        viewport,
        styleIds,
        styleCache?.colors,
        environment,
        theme,
        hitOwners,
        occupied,
        spans,
      );
    } else if (text !== "") {
      composeTextSpans(
        node,
        text,
        logicalRect,
        clippedRect,
        viewport,
        profile,
        focusedNodeId,
        inputSelection,
        hitOwners,
        selectionRange,
        style,
        selectionStyle,
        occupied,
        spans,
      );
    }
    spans.push(
      ...composeSelectedEmptyInputSpans(
        node,
        placement,
        logicalRect,
        clippedRect,
        viewport,
        inputSelection,
        selectionRange,
        selectionStyle,
        occupied,
        inputWindowRows(logicalRect, clippedRect),
      ),
    );
    if (paint.background !== "default") {
      spans.push(...composeBackgroundSpansForPlacement(placement, node, viewport, style, occupied));
    }
  }
  return Object.freeze(spans);
}

function composeTextSpans(
  node: SceneNode,
  text: string,
  logicalRect: LayoutResult["placements"][number]["rect"],
  clippedRect: NonNullable<LayoutResult["placements"][number]["clippedRect"]>,
  viewport: LayoutViewport,
  profile: UnicodeProfileId,
  focusedNodeId: string | bigint | null,
  inputSelection: InputCursorSelection | null | undefined,
  hitOwners: ReadonlyMap<string, string | null>,
  selectionRange: Readonly<{ readonly end: number; readonly start: number }> | null,
  style: string,
  selectionStyle: string,
  occupied: Set<string>,
  spans: CellFrameSpanInput[],
): void {
  const rendered =
    node.props.kind === "input"
      ? renderInputText(
          node,
          inputWindowColumns(logicalRect, clippedRect),
          inputWindowRows(logicalRect, clippedRect),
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
    const selected =
      selectionRange !== null &&
      span.sourceStart < selectionRange.end &&
      span.sourceEnd > selectionRange.start;
    spans.push({
      hitOwner: span.hitOwner,
      id: `${node.id}:${spans.length}`,
      linkId: null,
      row,
      semanticOwner: span.semanticOwner,
      sourceEnd: span.sourceEnd,
      sourceStart: span.sourceStart,
      startColumn,
      styleId: selected ? selectionStyle : style,
      text: span.text,
      width: span.width,
    });
    markOccupied(span.width, row, startColumn, occupied);
  }
}

function resolveCustomSurfacePaint(
  style: CustomSurfaceResolvedStyle,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  colors: StyleColorLoweringCache,
): PaintStyle {
  return resolveThemePaint(
    {
      background: style.background,
      emphasis: style.attributes,
      foreground: style.foreground,
    },
    environment,
    theme,
    colors,
  );
}

function composeCustomSurfaceSpans(
  surface: CustomSurfaceSnapshot,
  node: SceneNode,
  logicalRect: LayoutResult["placements"][number]["rect"],
  clippedRect: NonNullable<LayoutResult["placements"][number]["clippedRect"]>,
  viewport: LayoutViewport,
  styleIds: ReadonlyMap<string, string>,
  colors: StyleColorLoweringCache | undefined,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  hitOwners: ReadonlyMap<string, string | null>,
  occupied: Set<string>,
  spans: CellFrameSpanInput[],
): void {
  for (const entry of [...surface.cells, ...surface.runs]) {
    const row = logicalRect.y + entry.row;
    const startColumn = logicalRect.x + entry.column;
    if (!spanWithinRect(row, startColumn, entry.width, clippedRect)) continue;
    if (!spanFits(entry.width, row, startColumn, viewport, occupied)) continue;
    const paint = resolveCustomSurfacePaint(
      entry.style,
      environment,
      theme,
      colors ?? createStyleColorLoweringCache(),
    );
    const styleKey = paintStyleKey(paint);
    const styleId = styleIds.get(styleKey);
    if (styleId === undefined)
      throw new Error(`custom surface style record ${styleKey} is missing`);
    spans.push({
      hitOwner: entry.hitOwner ?? hitOwners.get(node.id) ?? null,
      id: `${node.id}:custom:${spans.length}`,
      linkId: null,
      row,
      semanticOwner: entry.semanticOwner,
      sourceEnd: null,
      sourceStart: null,
      startColumn,
      styleId,
      text: entry.text,
      width: entry.width,
    });
    markOccupied(entry.width, row, startColumn, occupied);
  }
}

function composeSelectedEmptyInputSpans(
  node: SceneNode,
  placement: LayoutResult["placements"][number],
  logicalRect: Readonly<{ readonly x: number; readonly y: number; readonly height: number }>,
  clippedRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>,
  viewport: LayoutViewport,
  selection: InputCursorSelection | null | undefined,
  selectionRange: Readonly<{ readonly end: number; readonly start: number }> | null,
  selectionStyle: string,
  occupied: Set<string>,
  rows: number,
): readonly CellFrameSpanInput[] {
  const selectedEmptyRows = selectedEmptyInputRows(
    node,
    logicalRect,
    clippedRect,
    selection,
    selectionRange,
    rows,
  );
  return selectedEmptyRows.size === 0
    ? Object.freeze([])
    : composeBackgroundSpansForPlacement(
        placement,
        node,
        viewport,
        selectionStyle,
        occupied,
        selectedEmptyRows,
      );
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
  // sizing it to the clip would shift rows and discard visible cells.
  return clippedRect.y > logicalRect.y ? logicalRect.height : clippedRect.height;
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

function selectedEmptyInputRows(
  node: SceneNode,
  logicalRect: Readonly<{ readonly x: number; readonly y: number; readonly height: number }>,
  clippedRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>,
  selection: InputCursorSelection | null | undefined,
  selectionRange: Readonly<{ readonly end: number; readonly start: number }> | null,
  rows: number,
): ReadonlySet<number> {
  if (node.props.kind !== "input" || !node.props.multiline || selectionRange === null) {
    return new Set<number>();
  }
  const lines = inputLineRanges(node.props.value);
  const maxTopLine = Math.max(0, lines.length - rows);
  const requestedCaret =
    selection?.cursor ??
    selection?.selectionEnd ??
    selection?.selectionStart ??
    node.props.value.length;
  const caretLine = inputLineIndexAt(lines, Math.min(requestedCaret, node.props.value.length));
  const topLine =
    selection?.viewport === undefined
      ? Math.min(maxTopLine, caretLine >= rows ? caretLine - rows + 1 : 0)
      : Math.min(Math.max(0, selection.viewport.topLine), maxTopLine);
  const selectedRows = new Set<number>();
  for (let lineIndex = topLine; lineIndex < topLine + rows; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined || line.start !== line.end) continue;
    const previous = lines[lineIndex - 1];
    const includesLineBoundary =
      selectionRange.start <= line.start && selectionRange.end > line.start;
    const includesPreviousBreak =
      previous !== undefined &&
      selectionRange.start < line.start &&
      selectionRange.end > previous.end;
    if (!includesLineBoundary && !includesPreviousBreak) continue;
    const row = logicalRect.y + lineIndex - topLine;
    if (row < clippedRect.y || row >= clippedRect.y + clippedRect.height) continue;
    selectedRows.add(row);
  }
  return selectedRows;
}

function composeBackgroundSpansForPlacement(
  placement: LayoutResult["placements"][number],
  node: SceneNode,
  viewport: LayoutViewport,
  style: string,
  occupied: Set<string>,
  selectedRows?: ReadonlySet<number>,
): readonly CellFrameSpanInput[] {
  const spans: CellFrameSpanInput[] = [];
  const rect = placement.clippedRect;
  if (rect === null) return Object.freeze(spans);
  for (let row = rect.y; row < rect.y + rect.height; row += 1) {
    let runStart: number | null = null;
    for (let column = rect.x; column <= rect.x + rect.width; column += 1) {
      const available =
        (selectedRows === undefined || selectedRows.has(row)) &&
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
