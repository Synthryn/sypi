import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  type AccessibilitySnapshot,
  type CellFrame,
  type CellStyleRecord,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import { normalizeSceneCandidate } from "./scene-admission.ts";
import {
  auto,
  fixed,
  flex,
  percent,
  solveLayout,
  type LayoutLength,
  type LayoutNode,
  type LayoutResult,
  type LayoutViewport,
} from "./layout.ts";
import { composeCellFrame, type CellFrameCursorInput, type CellFrameSpanInput } from "./frame.ts";
import {
  createAccessibilitySnapshot,
  type AccessibilityAction,
  type AccessibilitySourceNode,
} from "./accessibility.ts";
import {
  visualLayerRank,
  type FocusScopeDefinition,
  type HitRegion,
  type InteractionRect,
  type VisualLayer,
} from "./interaction.ts";
import {
  getUnicodeProfile,
  renderUnicode,
  segmentUnicode,
  type UnicodeProfileId,
  type UnicodeSpan,
} from "./unicode.ts";
import { wrapLineBreaks } from "./line-break.ts";

const SYNTHETIC_ROOT_ID = "sytui-surface-root";
const DEFAULT_THEME_PROFILE_HASH = sha256Text("sytui.theme.adaptive-terminal-default");
const DECIMAL_ID_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;

export interface SceneRenderOptions {
  readonly viewport: LayoutViewport;
  readonly profile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly frameId?: string | bigint;
  readonly sceneRevision?: string | bigint;
  readonly cursor?: CellFrameCursorInput | null;
  readonly focusedNodeId?: string | bigint | null;
}

export interface SceneRenderResult {
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegion[];
  readonly layout: LayoutResult;
}

/**
 * Admit a complete scene, solve its cell layout, render Unicode clusters, and
 * compose one immutable frame. Framework adapters call this instead of
 * maintaining a second renderer-specific scene traversal.
 */
export function renderScene(
  scene: SceneSnapshot,
  options: SceneRenderOptions,
): ContractResult<SceneRenderResult> {
  const admitted = normalizeSceneCandidate(scene);
  if (!admitted.ok) return admitted;

  try {
    const profile = getUnicodeProfile(options.profile);
    const nodes = new Map(scene.nodes.map((node) => [node.id, node] as const));
    const parents = mapNodeParents(scene);
    const hitOwners = buildHitOwners(nodes, parents);
    const layers = computeNodeLayers(scene, nodes);
    const layout = solveSceneLayout(scene, nodes, profile.id, options.viewport, layers);
    if (!layout.ok) return layout;

    const styles = collectStyles(layout.value, nodes);
    const spans = composeSceneSpans(
      layout.value,
      nodes,
      profile.id,
      options.viewport,
      styles.ids,
      layers,
      hitOwners,
    );
    const frame = composeCellFrame({
      columns: options.viewport.columns,
      cursor: options.cursor ?? null,
      frameId: options.frameId ?? scene.revision,
      links: [],
      rows: options.viewport.rows,
      sceneRevision: options.sceneRevision ?? scene.revision,
      spans,
      styles: styles.records,
      themeProfileHash: options.themeProfileHash ?? DEFAULT_THEME_PROFILE_HASH,
      unicodeProfileHash: profile.hash,
    });
    if (!frame.ok) return frame;
    const interactions = buildInteractionArtifacts(layout.value, nodes, layers, hitOwners);
    const accessibility = buildAccessibility(
      scene,
      layout.value,
      nodes,
      options.focusedNodeId ?? null,
    );
    if (!accessibility.ok) return accessibility;
    return contractSuccess(
      Object.freeze({
        accessibility: accessibility.value,
        frame: frame.value,
        focusOrder: interactions.focusOrder,
        focusScopes: interactions.focusScopes,
        hitRegions: interactions.hitRegions,
        layout: layout.value,
      }),
    );
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

export const renderSceneFrame = renderScene;
export const renderSceneSnapshot = renderScene;

function solveSceneLayout(
  scene: SceneSnapshot,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  layers: ReadonlyMap<string, VisualLayer>,
): ContractResult<LayoutResult> {
  const intrinsicHeights = new Map<string, number>();
  const surfaceByNode = mapNodeSurfaces(scene, nodes);
  const floatingBySurface = new Map<string, string[]>();
  for (const node of scene.nodes) {
    if (!isFloatingNode(node)) continue;
    const surfaceId = surfaceByNode.get(node.id);
    if (surfaceId === undefined) throw new Error(`floating node ${node.id} has no surface`);
    const nodesForSurface = floatingBySurface.get(surfaceId) ?? [];
    nodesForSurface.push(node.id);
    floatingBySurface.set(surfaceId, nodesForSurface);
  }
  let previous: LayoutResult | null = null;
  for (let pass = 0; pass < 4; pass += 1) {
    const layouts: LayoutResult[] = [];
    for (const surface of scene.surfaces) {
      const surfaceViewport = {
        columns: Math.min(viewport.columns, surface.columns),
        rows: Math.min(viewport.rows, surface.rows),
      };
      const roots = scene.roots
        .filter((root) => root.surfaceId === surface.id && !isFloatingNode(nodes.get(root.nodeId)))
        .map((root) => root.nodeId);
      const root = createLayoutTree(
        roots,
        nodes,
        profile,
        surfaceViewport,
        surface.id,
        intrinsicHeights,
      );
      const solved = solveLayout({ root, viewport: surfaceViewport });
      if (!solved.ok) return solved;
      layouts.push(solved.value);
      for (const floatingId of floatingBySurface.get(surface.id) ?? []) {
        const floatingTree = createLayoutTree(
          [floatingId],
          nodes,
          profile,
          surfaceViewport,
          surface.id,
          intrinsicHeights,
          `${SYNTHETIC_ROOT_ID}:floating:${floatingId}`,
        );
        const floating = solveLayout({ root: floatingTree, viewport: surfaceViewport });
        if (!floating.ok) return floating;
        layouts.push(
          anchorFloatingLayout(
            floating.value,
            surfaceViewport,
            visualLayerRank(layers.get(floatingId) ?? "content"),
            floatingId,
          ),
        );
      }
    }
    const merged = mergeSurfaceLayouts(layouts, viewport);
    let changed = false;
    for (const placement of merged.placements) {
      const node = nodes.get(placement.id);
      if (
        node === undefined ||
        textForNode(node) === "" ||
        node.style.layout.height.kind !== "auto"
      ) {
        continue;
      }
      const width = placement.rect.width;
      if (width < 1) continue;
      const measured = wrappedTextRows(textForNode(node), width, profile);
      const current = intrinsicHeights.get(node.id) ?? 0;
      if (measured > current) {
        intrinsicHeights.set(node.id, measured);
        changed = true;
      }
    }
    previous = merged;
    if (!changed) return contractSuccess(merged);
  }
  if (previous !== null) return contractSuccess(previous);
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a scene that converges to a bounded layout"],
    received: ["layout did not converge"],
    remedy: "reduce the scene text or viewport dimensions and retry",
    context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
  });
}

function mergeSurfaceLayouts(
  layouts: readonly LayoutResult[],
  viewport: LayoutViewport,
): LayoutResult {
  const placements: LayoutResult["placements"][number][] = [];
  const diagnostics: LayoutResult["diagnostics"][number][] = [];
  const activeConditions: string[] = [];
  let sourceOrder = 0;
  for (const layout of layouts) {
    for (const placement of layout.placements) {
      placements.push(Object.freeze({ ...placement, sourceOrder: sourceOrder }));
      sourceOrder += 1;
    }
    diagnostics.push(...layout.diagnostics);
    activeConditions.push(...layout.activeConditions);
  }
  const frozenPlacements = Object.freeze(placements);
  const frozenDiagnostics = Object.freeze(diagnostics);
  const frozenConditions = Object.freeze(activeConditions);
  const canonicalJson = JSON.stringify({
    activeConditions: frozenConditions,
    diagnostics: frozenDiagnostics,
    placements: frozenPlacements,
    viewport,
  });
  return Object.freeze({
    activeConditions: frozenConditions,
    canonicalJson,
    diagnostics: frozenDiagnostics,
    placements: frozenPlacements,
    semanticHash: sha256Text(canonicalJson),
    viewport: Object.freeze({ ...viewport }),
  });
}

function mapNodeSurfaces(
  scene: SceneSnapshot,
  nodes: ReadonlyMap<string, SceneNode>,
): ReadonlyMap<string, string> {
  const surfaceByNode = new Map<string, string>();
  const visit = (nodeId: string, surfaceId: string): void => {
    const node = nodes.get(nodeId);
    if (node === undefined) throw new Error(`scene node ${nodeId} is missing`);
    if (surfaceByNode.has(node.id)) return;
    const targetSurface = node.props.kind === "portal" ? node.portalTarget : surfaceId;
    if (targetSurface === null) throw new Error(`portal node ${node.id} has no target surface`);
    surfaceByNode.set(node.id, targetSurface);
    for (const childId of node.children) visit(childId, targetSurface);
  };
  for (const root of scene.roots) visit(root.nodeId, root.surfaceId);
  return surfaceByNode;
}

function mapNodeParents(scene: SceneSnapshot): ReadonlyMap<string, string> {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const childId of node.children) {
      if (!parents.has(childId)) parents.set(childId, node.id);
    }
  }
  return parents;
}

function isFloatingNode(node: SceneNode | undefined): boolean {
  return node?.props.kind === "overlay" || node?.props.kind === "portal";
}

function anchorFloatingLayout(
  layout: LayoutResult,
  viewport: LayoutViewport,
  zIndex: number,
  floatingId: string,
): LayoutResult {
  const anchor = surfaceOverlayAnchor();
  const syntheticRootId = `${SYNTHETIC_ROOT_ID}:floating:${floatingId}`;
  const placements = layout.placements.map((placement) => {
    const rect = offsetRect(placement.rect, anchor);
    const contentRect = offsetRect(placement.contentRect, anchor);
    const clippedRect =
      placement.clippedRect === null
        ? null
        : clipRect(offsetRect(placement.clippedRect, anchor), viewport);
    return Object.freeze({
      ...placement,
      clippedRect,
      contentRect,
      isOverlay: placement.id !== syntheticRootId,
      rect,
      visible: placement.visible && clippedRect !== null,
      zIndex,
    });
  });
  const frozenPlacements = Object.freeze(placements);
  const canonicalJson = JSON.stringify({
    activeConditions: layout.activeConditions,
    diagnostics: layout.diagnostics,
    placements: frozenPlacements,
    viewport,
  });
  return Object.freeze({
    ...layout,
    canonicalJson,
    placements: frozenPlacements,
    semanticHash: sha256Text(canonicalJson),
    viewport: Object.freeze({ ...viewport }),
  });
}

function surfaceOverlayAnchor(): Readonly<{ readonly x: number; readonly y: number }> {
  return Object.freeze({ x: 0, y: 0 });
}

function offsetRect(
  rect: LayoutResult["placements"][number]["rect"],
  offset: Readonly<{ readonly x: number; readonly y: number }>,
): LayoutResult["placements"][number]["rect"] {
  return {
    height: rect.height,
    width: rect.width,
    x: rect.x + offset.x,
    y: rect.y + offset.y,
  };
}

function clipRect(
  rect: LayoutResult["placements"][number]["rect"],
  viewport: LayoutViewport,
): LayoutResult["placements"][number]["rect"] | null {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const right = Math.min(viewport.columns, rect.x + rect.width);
  const bottom = Math.min(viewport.rows, rect.y + rect.height);
  if (right <= x || bottom <= y) return null;
  return { height: bottom - y, width: right - x, x, y };
}

function createLayoutTree(
  roots: readonly string[],
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  surfaceId: string,
  intrinsicHeights: ReadonlyMap<string, number>,
  syntheticRootId = `${SYNTHETIC_ROOT_ID}:${surfaceId}`,
): LayoutNode {
  return {
    align: "stretch",
    children: roots.map((nodeId) =>
      nodeToLayout(nodeId, nodes, profile, viewport, "row", intrinsicHeights),
    ),
    direction: "row",
    height: fixed(viewport.rows),
    id: syntheticRootId,
    width: fixed(viewport.columns),
  };
}

function nodeToLayout(
  nodeId: string,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  parentAxis: "row" | "column" = "row",
  intrinsicHeights: ReadonlyMap<string, number> = new Map(),
): LayoutNode {
  const node = nodes.get(nodeId);
  if (node === undefined) throw new Error(`scene node ${nodeId} is missing`);
  const props = node.props;
  const text = textForNode(node);
  const metrics = textMetrics(text, profile);
  const boundedMetrics = metricsForLayout(metrics, viewport);
  const intrinsicHeight = Math.min(
    viewport.rows,
    intrinsicHeights.get(node.id) ?? boundedMetrics.height,
  );
  const layout = node.style.layout;
  const children = node.children
    .map((childId) =>
      isFloatingNode(nodes.get(childId))
        ? null
        : nodeToLayout(childId, nodes, profile, viewport, layout.direction, intrinsicHeights),
    )
    .filter((child): child is LayoutNode => child !== null);
  const scroll =
    props.kind === "scroll-area"
      ? { columns: props.offsetColumn, rows: props.offsetRow }
      : undefined;
  return {
    children,
    direction: layout.direction,
    gap: layout.gap,
    height: toLayoutLength(layout.height, parentAxis === "row"),
    id: node.id,
    intrinsic: {
      ...boundedMetrics,
      height: intrinsicHeight,
    },
    overflow: layout.overflow,
    padding: uniformInsets(layout.padding),
    scroll,
    width: toLayoutLength(layout.width, parentAxis === "column"),
  };
}

interface TextMetrics {
  readonly width: number;
  readonly height: number;
}

function textMetrics(text: string, profile: UnicodeProfileId): TextMetrics {
  if (text === "") return { height: 0, width: 0 };
  const result = segmentUnicode({ profile, text });
  if (!result.ok) throw new Error(`text measurement failed: ${result.error.code}`);
  let height = 1;
  for (const cluster of result.value.clusters) {
    if (cluster.kind === "hard-break") height += 1;
  }
  return { height, width: result.value.maxLineWidth };
}

function wrappedTextRows(text: string, columns: number, profile: UnicodeProfileId): number {
  if (text === "") return 0;
  return Math.max(
    1,
    wrapLineBreaks({
      ambiguousWidth: getUnicodeProfile(profile).ambiguousWidth,
      columns,
      text,
    }).length,
  );
}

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

function metricsForLayout(metrics: TextMetrics, viewport: LayoutViewport): TextMetrics {
  return {
    height: Math.min(metrics.height, viewport.rows),
    width: Math.min(metrics.width, viewport.columns),
  };
}

function toLayoutLength(
  value: SceneNode["style"]["layout"]["width"],
  crossAxis: boolean,
): LayoutLength {
  switch (value.kind) {
    case "auto":
      return auto();
    case "cells":
      return fixed(value.value);
    case "percent":
      return percent(percentValue(value.basisPoints));
    case "fraction":
      return crossAxis ? percent("100") : flex(String(value.weight));
  }
}

function percentValue(basisPoints: number): string {
  const encoded = String(basisPoints).padStart(3, "0");
  const whole = encoded.slice(0, -2);
  const fraction = encoded.slice(-2).replace(/0+$/u, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

function uniformInsets(padding: number): Readonly<{
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}> {
  return { bottom: padding, left: padding, right: padding, top: padding };
}

function computeNodeLayers(
  scene: SceneSnapshot,
  nodes: ReadonlyMap<string, SceneNode>,
): ReadonlyMap<string, VisualLayer> {
  const layers = new Map<string, VisualLayer>();
  const visit = (nodeId: string, inherited: VisualLayer): void => {
    const node = nodes.get(nodeId);
    if (node === undefined) return;
    const layer = nodeLayer(node, inherited);
    layers.set(node.id, layer);
    for (const child of node.children) visit(child, layer);
  };
  for (const root of scene.roots) visit(root.nodeId, "content");
  return layers;
}

function nodeLayer(node: SceneNode, inherited: VisualLayer): VisualLayer {
  if (node.props.kind === "overlay") return node.props.layer;
  if (node.props.kind === "portal") return "popover";
  return inherited;
}

function layerForNode(
  node: SceneNode | undefined,
  layers: ReadonlyMap<string, VisualLayer>,
): VisualLayer {
  return node === undefined ? "content" : (layers.get(node.id) ?? "content");
}

function collectStyles(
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

function composeSceneSpans(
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

interface InteractionArtifacts {
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegion[];
}

function buildInteractionArtifacts(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
  hitOwners: ReadonlyMap<string, string | null>,
): InteractionArtifacts {
  const focusOrder: bigint[] = [];
  const modalFocus: bigint[] = [];
  const hitRegions: HitRegion[] = [];
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (node === undefined || !placement.visible || placement.clippedRect === null) continue;
    const layer = layerForNode(node, layers);
    const targetId = parseDecimalId(node.id);
    const hitOwner = hitOwners.get(node.id) ?? null;
    const rect = interactionRect(placement.rect);
    const clippedRect = interactionRect(placement.clippedRect);
    if (node.style.interaction.focusable && !node.style.interaction.disabled) {
      focusOrder.push(targetId);
      if (layer === "modal") modalFocus.push(targetId);
    }
    hitRegions.push(
      Object.freeze({
        clipRect: clippedRect,
        disabled: node.style.interaction.disabled,
        layer,
        ownerId: hitOwner === null ? targetId : parseDecimalId(hitOwner),
        ownerSpan: clippedRect,
        paintOrder: visualLayerRank(layer) * 1_000_000 + placement.sourceOrder,
        pointerEvents: hitOwner === null ? "none" : node.style.interaction.pointerEvents,
        rect,
        targetId,
        visible: true,
        ...(node.props.kind === "scroll-area"
          ? {
              scrollOffset: Object.freeze({
                column: node.props.offsetColumn,
                row: node.props.offsetRow,
              }),
            }
          : {}),
      }),
    );
  }
  const scopes: FocusScopeDefinition[] = [
    Object.freeze({ id: "root", nodeIds: Object.freeze(focusOrder) }),
  ];
  if (modalFocus.length > 0) {
    scopes.push(
      Object.freeze({
        id: "modal",
        modal: true,
        nodeIds: Object.freeze(modalFocus),
        parentId: "root",
      }),
    );
  }
  return Object.freeze({
    focusOrder: Object.freeze(focusOrder),
    focusScopes: Object.freeze(scopes),
    hitRegions: Object.freeze(hitRegions),
  });
}

function interactionRect(
  rect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>,
): InteractionRect {
  return Object.freeze({ column: rect.x, height: rect.height, row: rect.y, width: rect.width });
}

function buildAccessibility(
  scene: SceneSnapshot,
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  focusedNodeId: string | bigint | null,
): ContractResult<AccessibilitySnapshot> {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) parents.set(child, node.id);
  }
  const semanticIds = new Set(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  const placements = new Map(
    layout.placements
      .filter((placement) => nodes.has(placement.id))
      .map((placement) => [placement.id, placement] as const),
  );
  const sources: AccessibilitySourceNode[] = [];
  for (const node of scene.nodes) {
    const semantics = node.semantics;
    if (semantics === null) continue;
    const placement = placements.get(node.id);
    const text = textForNode(node);
    const bounds =
      placement?.clippedRect === null || placement?.clippedRect === undefined
        ? null
        : interactionRect(placement.clippedRect);
    sources.push({
      actions: accessibilityActions(node),
      bounds,
      description: semantics.description,
      id: parseDecimalId(node.id),
      live: semantics.live,
      name: semantics.name,
      parentId: semanticParent(node.id, parents, semanticIds),
      relationships: semantics.relationships.map(parseDecimalId),
      role: semantics.role,
      sensitive: semantics.sensitive,
      state: semantics.state,
      text: semantics.sensitive ? "" : text,
      textRange: semantics.sensitive ? null : { end: text.length, start: 0 },
      value: semantics.value,
    });
  }
  const focused = normalizeFocusedId(focusedNodeId);
  return createAccessibilitySnapshot({
    focusedNodeId: focused !== null && semanticIds.has(focused.toString()) ? focused : null,
    fullResync: true,
    nodes: sources,
    revision: parseDecimalId(scene.revision),
    sessionGeneration: parseDecimalId(scene.sessionGeneration),
  });
}

function semanticParent(
  nodeId: string,
  parents: ReadonlyMap<string, string>,
  semanticIds: ReadonlySet<string>,
): bigint | null {
  let parent = parents.get(nodeId);
  while (parent !== undefined) {
    if (semanticIds.has(parent)) return parseDecimalId(parent);
    parent = parents.get(parent);
  }
  return null;
}

function accessibilityActions(node: SceneNode): readonly AccessibilityAction[] {
  const actions: AccessibilityAction[] = [];
  if (node.bindings.length > 0) actions.push("activate");
  if (node.style.interaction.focusable) actions.push("focus");
  if (node.props.kind === "input") actions.push("set-value");
  return Object.freeze([...new Set(actions)]);
}

function normalizeFocusedId(value: string | bigint | null): bigint | null {
  if (value === null) return null;
  if (typeof value === "bigint") {
    if (value < 0n) throw new Error("focused node ID must be non-negative");
    return value;
  }
  return parseDecimalId(value);
}

function parseDecimalId(value: string): bigint {
  if (!DECIMAL_ID_PATTERN.test(value)) throw new Error("scene ID must be a decimal string");
  return BigInt(value);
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

function buildHitOwners(
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
): ReadonlyMap<string, string | null> {
  const owners = new Map<string, string | null>();
  for (const node of nodes.values()) owners.set(node.id, hitOwnerFor(node, nodes, parents));
  return owners;
}

function hitOwnerFor(
  node: SceneNode,
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
): string | null {
  const seen = new Set<string>();
  let candidate: SceneNode | undefined = node;
  while (candidate !== undefined) {
    if (seen.has(candidate.id)) throw new Error(`scene parent cycle at ${candidate.id}`);
    seen.add(candidate.id);
    if (
      !candidate.style.interaction.disabled &&
      candidate.style.interaction.pointerEvents !== "none" &&
      (isPointerActionable(candidate) || isExplicitHitBoundary(candidate))
    ) {
      return candidate.id;
    }
    const parentId = parents.get(candidate.id);
    candidate = parentId === undefined ? undefined : nodes.get(parentId);
  }
  return null;
}

function isPointerActionable(node: SceneNode): boolean {
  return node.bindings.some((binding) => !binding.disabled && binding.pointerRoutes.length > 0);
}

function isExplicitHitBoundary(node: SceneNode): boolean {
  if (node.style.interaction.focusable) return true;
  if (node.props.kind === "text" && node.props.selectable) return true;
  const role = node.semantics?.role;
  return (
    role === "button" ||
    role === "link" ||
    role === "menuitem" ||
    role === "tab" ||
    role === "textbox" ||
    role === "treeitem"
  );
}

function textForNode(node: SceneNode): string {
  switch (node.props.kind) {
    case "custom-surface":
      return node.props.alt;
    case "input":
      return node.props.value === "" ? node.props.placeholder : node.props.value;
    case "text":
      return node.props.text;
    case "view":
      return "";
    case "overlay":
    case "portal":
    case "scroll-area":
      return "";
  }
}

function renderFailure(cause: unknown): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a complete scene that can be laid out and composed into a CellFrame"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the scene layout, text, and viewport values and retry",
    context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
  });
}
