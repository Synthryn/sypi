import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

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
import { visualLayerRank, type VisualLayer } from "./interaction.ts";
import {
  renderUnicode,
  segmentUnicode,
  type UnicodeProfileId,
  type UnicodeSpan,
} from "./unicode.ts";
import {
  SYNTHETIC_ROOT_ID,
  displayTextForNode,
  inputDisplayText,
  renderFailure,
} from "./render-shared.ts";
import type { ResolvedStyleEnvironment } from "./style-theme.ts";
import type { ResolvedTheme } from "./style.ts";

const MAX_RENDER_ROWS = 32_768;

export function solveSceneLayout(
  scene: SceneSnapshot,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  layers: ReadonlyMap<string, VisualLayer>,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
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
        environment,
        theme,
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
          environment,
          theme,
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
        (node.props.kind === "input" && !node.props.multiline
          ? inputDisplayText(node)
          : displayTextForNode(node, environment, theme)) === "" ||
        node.style.layout.height.kind !== "auto"
      ) {
        continue;
      }
      const width = placement.rect.width;
      if (width < 1) continue;
      const text =
        node.props.kind === "input" && !node.props.multiline
          ? inputDisplayText(node)
          : displayTextForNode(node, environment, theme);
      const measured =
        node.props.kind === "input" && !node.props.multiline
          ? 1
          : wrappedTextRows(text, width, profile);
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
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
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
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  syntheticRootId = `${SYNTHETIC_ROOT_ID}:${surfaceId}`,
): LayoutNode {
  return {
    align: "stretch",
    children: roots.map((nodeId) =>
      nodeToLayout(nodeId, nodes, profile, viewport, "row", intrinsicHeights, environment, theme),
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
  intrinsicHeights: ReadonlyMap<string, number> = new Map<string, number>(),
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
): LayoutNode {
  const node = nodes.get(nodeId);
  if (node === undefined) throw new Error(`scene node ${nodeId} is missing`);
  const props = node.props;
  const text =
    node.props.kind === "input" && !node.props.multiline
      ? inputDisplayText(node)
      : displayTextForNode(node, environment, theme);
  const metrics = textMetrics(text, profile);
  const boundedMetrics = metricsForLayout(metrics, viewport);
  const inputMetrics =
    props.kind === "input"
      ? {
          height: props.multiline ? Math.max(1, boundedMetrics.height) : 1,
          width: Math.min(viewport.columns, Math.max(1, boundedMetrics.width + 1)),
        }
      : boundedMetrics;
  const intrinsicHeight = Math.min(
    viewport.rows,
    intrinsicHeights.get(node.id) ?? inputMetrics.height,
  );
  const layout = node.style.layout;
  const children = node.children
    .map((childId) =>
      isFloatingNode(nodes.get(childId))
        ? null
        : nodeToLayout(
            childId,
            nodes,
            profile,
            viewport,
            layout.direction,
            intrinsicHeights,
            environment,
            theme,
          ),
    )
    .filter((child): child is LayoutNode => child !== null);
  const scroll =
    props.kind === "scroll-area"
      ? { columns: props.offsetColumn, rows: props.offsetRow }
      : undefined;
  const intrinsic =
    text === "" && children.length > 0
      ? undefined
      : {
          ...boundedMetrics,
          ...(props.kind === "input" ? inputMetrics : {}),
          height: intrinsicHeight,
        };
  return {
    children,
    direction: layout.direction,
    gap: layout.gap,
    height: toLayoutLength(layout.height, parentAxis === "row"),
    id: node.id,
    intrinsic,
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
  const rendered = renderUnicode({
    columns,
    profile,
    rows: MAX_RENDER_ROWS,
    semanticOwner: "0",
    text,
    wrap: true,
  });
  if (!rendered.ok) throw new Error(`text measurement failed: ${rendered.error.code}`);
  // `renderUnicode` emits the line that precedes a hard break, but the empty
  // line after a trailing break has no spans to visit.  It still consumes a
  // terminal row and must participate in auto-height measurement; otherwise a
  // node authored as `"value\\n"` loses its final blank row on the next layout
  // pass.
  const trailingHardBreak = rendered.value.clusters.at(-1)?.kind === "hard-break";
  return Math.max(1, rendered.value.usedRows + (trailingHardBreak ? 1 : 0));
}

export function renderWrappedText(
  text: string,
  columns: number,
  rows: number,
  profile: UnicodeProfileId,
  semanticOwner: string,
  hitOwner: string | null,
  wrap = true,
): ContractResult<readonly UnicodeSpan[]> {
  try {
    const rendered = renderUnicode({
      columns,
      hitOwner,
      profile,
      rows,
      semanticOwner,
      text,
      wrap,
    });
    if (!rendered.ok) return rendered;
    return contractSuccess(Object.freeze([...rendered.value.spans]));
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

export function computeNodeLayers(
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

export function layerForNode(
  node: SceneNode | undefined,
  layers: ReadonlyMap<string, VisualLayer>,
): VisualLayer {
  return node === undefined ? "content" : (layers.get(node.id) ?? "content");
}
