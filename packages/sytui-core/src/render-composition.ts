import {
  contractSuccess,
  type CellStyleRecord,
  type ContractResult,
  type SceneNode,
} from "@sytui/spec";

import { type CellFrameSpanInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { visualLayerRank, type VisualLayer } from "./interaction.ts";
import { layerForNode } from "./render-layout.ts";
import {
  getUnicodeProfile,
  renderUnicode,
  type UnicodeProfileId,
  type UnicodeSpan,
} from "./unicode.ts";
import { wrapLineBreaks } from "./line-break.ts";
import { renderFailure, textForNode } from "./render-shared.ts";

function renderWrappedText(
  text: string,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  semanticOwner: string,
  hitOwner: string | null,
): ContractResult<readonly UnicodeSpan[]> {
  try {
    const lines = wrapLineBreaks({
      ambiguousWidth: getUnicodeProfile(profile).ambiguousWidth,
      columns,
      text,
    });
    const spans: UnicodeSpan[] = [];
    for (let lineIndex = 0; lineIndex < lines.length && lineIndex < rows; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line === undefined || line.text === "") continue;
      const rendered = renderUnicode({
        columns,
        initialColumn: 0,
        profile,
        rows: 1,
        semanticOwner,
        hitOwner,
        text: line.text,
        wrap: false,
      });
      if (!rendered.ok) return rendered;
      for (const span of rendered.value.spans) {
        spans.push(
          Object.freeze({
            ...span,
            id: `${semanticOwner}:span-${spans.length}`,
            row: lineIndex,
            sourceEnd: span.sourceEnd + line.sourceStart,
            sourceStart: span.sourceStart + line.sourceStart,
          }),
        );
      }
    }
    return contractSuccess(Object.freeze(spans));
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

function spanFits(
  width: number,
  row: number,
  column: number,
  viewport: LayoutViewport,
  occupied: ReadonlySet<string>,
  backgroundRanks: ReadonlyMap<string, number>,
  nodeLayerRank: number,
): boolean {
  if (row < 0 || row >= viewport.rows || column < 0 || column + width > viewport.columns) {
    return false;
  }
  for (let offset = 0; offset < width; offset += 1) {
    const key = cellKey(row, column + offset);
    if (occupied.has(key) || (backgroundRanks.get(key) ?? -1) > nodeLayerRank) return false;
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
): Readonly<{
  readonly records: readonly CellStyleRecord[];
  readonly ids: ReadonlyMap<string, string>;
}> {
  const records: CellStyleRecord[] = [];
  const ids = new Map<string, string>();
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (
      node === undefined ||
      (textForNode(node) === "" && node.style.paint.background === "default")
    ) {
      continue;
    }
    const paint = node.style.paint;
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
): readonly CellFrameSpanInput[] {
  const occupied = new Set<string>();
  const spans: CellFrameSpanInput[] = [];
  const backgroundRanks = collectBackgroundRanks(layout, nodes, layers);
  const placements = layout.placements.toSorted((left, right) => {
    const leftLayer = visualLayerRank(layerForNode(nodes.get(left.id), layers));
    const rightLayer = visualLayerRank(layerForNode(nodes.get(right.id), layers));
    return rightLayer - leftLayer || right.sourceOrder - left.sourceOrder;
  });
  for (const placement of placements) {
    const node = nodes.get(placement.id);
    const rect = placement.clippedRect;
    if (node === undefined || rect === null || rect.width < 1 || rect.height < 1) continue;
    const text = textForNode(node);
    if (text === "") continue;
    const rendered = renderWrappedText(
      text,
      rect.width,
      rect.height,
      profile,
      node.id,
      hitOwners.get(node.id) ?? null,
    );
    if (!rendered.ok) throw new Error(`text rendering failed: ${rendered.error.code}`);
    const styleKey = JSON.stringify([
      node.style.paint.foreground,
      node.style.paint.background,
      node.style.paint.emphasis,
    ]);
    const style = styleIds.get(styleKey);
    if (style === undefined) throw new Error(`style record ${styleKey} is missing`);
    const nodeLayerRank = visualLayerRank(layerForNode(node, layers));
    for (const span of rendered.value) {
      const row = rect.y + span.row;
      const startColumn = rect.x + span.startColumn;
      if (
        !spanFits(span.width, row, startColumn, viewport, occupied, backgroundRanks, nodeLayerRank)
      ) {
        continue;
      }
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
  return Object.freeze([
    ...spans,
    ...composeBackgroundSpans(layout, nodes, layers, viewport, styleIds, occupied),
  ]);
}

function collectBackgroundRanks(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
): ReadonlyMap<string, number> {
  const ranks = new Map<string, number>();
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    const rect = placement.clippedRect;
    if (node === undefined || rect === null || node.style.paint.background === "default") continue;
    const rank = visualLayerRank(layerForNode(node, layers));
    for (let row = rect.y; row < rect.y + rect.height; row += 1) {
      for (let column = rect.x; column < rect.x + rect.width; column += 1) {
        const key = cellKey(row, column);
        ranks.set(key, Math.max(ranks.get(key) ?? -1, rank));
      }
    }
  }
  return ranks;
}

function composeBackgroundSpans(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
  viewport: LayoutViewport,
  styleIds: ReadonlyMap<string, string>,
  occupied: Set<string>,
): readonly CellFrameSpanInput[] {
  const spans: CellFrameSpanInput[] = [];
  const placements = layout.placements.toSorted((left, right) => {
    const leftLayer = visualLayerRank(layerForNode(nodes.get(left.id), layers));
    const rightLayer = visualLayerRank(layerForNode(nodes.get(right.id), layers));
    return rightLayer - leftLayer || right.sourceOrder - left.sourceOrder;
  });
  for (const placement of placements) {
    const node = nodes.get(placement.id);
    const rect = placement.clippedRect;
    if (node === undefined || rect === null || node.style.paint.background === "default") continue;
    const styleKey = JSON.stringify([
      node.style.paint.foreground,
      node.style.paint.background,
      node.style.paint.emphasis,
    ]);
    const style = styleIds.get(styleKey);
    if (style === undefined) throw new Error(`background style record ${styleKey} is missing`);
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
  }
  return Object.freeze(spans);
}
