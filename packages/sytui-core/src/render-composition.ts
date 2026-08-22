import { type CellStyleRecord, type SceneNode } from "@sytui/spec";

import { type CellFrameSpanInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { visualLayerRank, type VisualLayer } from "./interaction.ts";
import { layerForNode, renderWrappedText } from "./render-layout.ts";
import { type UnicodeProfileId } from "./unicode.ts";
import { textForNode } from "./render-shared.ts";
import {
  resolveThemeGlyphText,
  resolveThemePaint,
  type ResolvedStyleEnvironment,
} from "./style-theme.ts";
import type { ResolvedTheme } from "./style.ts";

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
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (node === undefined) continue;
    const paint = resolveThemePaint(node.style.paint, environment, theme);
    if (textForNode(node) === "" && paint.background === "default") {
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
): readonly CellFrameSpanInput[] {
  const occupied = new Set<string>();
  const spans: CellFrameSpanInput[] = [];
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
    const glyphName = node.props.kind === "text" ? node.props.glyph : undefined;
    const text = resolveThemeGlyphText(
      textForNode(node),
      environment.ascii,
      glyphName,
      theme.glyphs,
    );
    const paint = resolveThemePaint(node.style.paint, environment, theme);
    if (text === "" && paint.background === "default") continue;
    const styleKey = JSON.stringify([paint.foreground, paint.background, paint.emphasis]);
    const style = styleIds.get(styleKey);
    if (style === undefined) throw new Error(`style record ${styleKey} is missing`);
    if (text !== "") {
      const rendered = renderWrappedText(
        text,
        logicalRect.width,
        logicalRect.height,
        profile,
        node.id,
        hitOwners.get(node.id) ?? null,
      );
      if (!rendered.ok) throw new Error(`text rendering failed: ${rendered.error.code}`);
      for (const span of rendered.value) {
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
