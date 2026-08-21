import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  sha256Text,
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
  getUnicodeProfile,
  renderUnicode,
  segmentUnicode,
  type UnicodeProfileId,
} from "./unicode.ts";

const SYNTHETIC_ROOT_ID = "sytui-surface-root";
const DEFAULT_THEME_PROFILE_HASH = sha256Text("sytui.theme.adaptive-terminal-default");

export interface SceneRenderOptions {
  readonly viewport: LayoutViewport;
  readonly profile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly frameId?: string | bigint;
  readonly sceneRevision?: string | bigint;
  readonly cursor?: CellFrameCursorInput | null;
}

export interface SceneRenderResult {
  readonly frame: CellFrame;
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
    const layoutTree = createLayoutTree(scene, nodes, profile.id, options.viewport);
    const layout = solveLayout({
      root: layoutTree,
      viewport: options.viewport,
    });
    if (!layout.ok) return layout;

    const styles = collectStyles(layout.value, nodes);
    const spans = composeSceneSpans(layout.value, nodes, profile.id, options.viewport, styles.ids);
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
    return contractSuccess(Object.freeze({ frame: frame.value, layout: layout.value }));
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

export const renderSceneFrame = renderScene;
export const renderSceneSnapshot = renderScene;

function createLayoutTree(
  scene: SceneSnapshot,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
): LayoutNode {
  const roots = scene.roots.map((root) => nodeToLayout(root.nodeId, nodes, profile, viewport));
  return {
    align: "stretch",
    children: roots,
    direction: "row",
    height: fixed(viewport.rows),
    id: SYNTHETIC_ROOT_ID,
    width: fixed(viewport.columns),
  };
}

function nodeToLayout(
  nodeId: string,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  parentAxis: "row" | "column" = "row",
): LayoutNode {
  const node = nodes.get(nodeId);
  if (node === undefined) throw new Error(`scene node ${nodeId} is missing`);
  const props = node.props;
  const text = textForNode(node);
  const metrics = textMetrics(text, profile);
  const layout = node.style.layout;
  const children = node.children.map((childId) =>
    nodeToLayout(childId, nodes, profile, viewport, layout.direction),
  );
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
    intrinsic: metricsForLayout(metrics, viewport),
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
      return percent(String(value.basisPoints / 1000));
    case "fraction":
      return crossAxis ? percent("100") : flex(String(value.weight));
  }
}

function uniformInsets(padding: number): Readonly<{
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}> {
  return { bottom: padding, left: padding, right: padding, top: padding };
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
    if (node === undefined || textForNode(node) === "") continue;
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
): readonly CellFrameSpanInput[] {
  const occupied = new Set<string>();
  const spans: CellFrameSpanInput[] = [];
  const placements = layout.placements.toSorted(
    (left, right) => right.sourceOrder - left.sourceOrder,
  );
  for (const placement of placements) {
    const node = nodes.get(placement.id);
    const rect = placement.clippedRect;
    if (node === undefined || rect === null || rect.width < 1 || rect.height < 1) continue;
    const text = textForNode(node);
    if (text === "") continue;
    const rendered = renderUnicode({
      columns: rect.width,
      hitOwner: hitOwnerFor(node),
      profile,
      rows: rect.height,
      semanticOwner: node.id,
      text,
      wrap: true,
    });
    if (!rendered.ok) throw new Error(`text rendering failed: ${rendered.error.code}`);
    const styleKey = JSON.stringify([
      node.style.paint.foreground,
      node.style.paint.background,
      node.style.paint.emphasis,
    ]);
    const style = styleIds.get(styleKey);
    if (style === undefined) throw new Error(`style record ${styleKey} is missing`);
    for (const span of rendered.value.spans) {
      const row = rect.y + span.row;
      const startColumn = rect.x + span.startColumn;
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
  return spans;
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
    if (occupied.has(cellKey(row, column + offset))) return false;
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

function hitOwnerFor(node: SceneNode): string | null {
  return node.style.interaction.disabled || node.style.interaction.pointerEvents === "none"
    ? null
    : node.id;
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
      return node.props.label ?? "";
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
