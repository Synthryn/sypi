import {
  contractSuccess,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import { composeCellFrame, type CellFrameCursorInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { getUnicodeProfile, type UnicodeProfileId } from "./unicode.ts";
import { admittedSceneSnapshot, normalizeSceneCandidate } from "./scene-admission.ts";
import { collectStyles, composeSceneSpans } from "./render-composition.ts";
import { computeNodeLayers, solveSceneLayout } from "./render-layout.ts";
import { buildAccessibility, buildHitOwners, mapNodeParents } from "./render-interaction.ts";
import { buildSceneRenderInteraction, type SceneRenderInteraction } from "./render-artifacts.ts";
import { attachBackgroundHitOwners } from "./render-pipeline-spans.ts";
import { renderFailure } from "./render-shared.ts";
import {
  resolveStyleEnvironment,
  resolveTheme,
  resolvedThemeProfileHash,
  type ResolvedStyleEnvironment,
} from "./style-theme.ts";
import type { ResolvedTheme, StyleEnvironment, StyleTheme } from "./style.ts";

export interface SceneRenderOptions {
  readonly viewport: LayoutViewport;
  readonly profile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly frameId?: string | bigint;
  readonly sceneRevision?: string | bigint;
  readonly cursor?: CellFrameCursorInput | null;
  readonly focusedNodeId?: string | bigint | null;
  readonly styleEnvironment?: StyleEnvironment;
  /** Theme registry used to resolve semantic glyph identities in the scene. */
  readonly theme?: StyleTheme;
}

export interface SceneRenderResult extends SceneRenderInteraction {
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly layout: LayoutResult;
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

interface RenderOptionsSnapshot {
  readonly cursor: CellFrameCursorInput | null;
  readonly focusedNodeId: string | bigint | null;
  readonly frameId: string | bigint | undefined;
  readonly profile: UnicodeProfileId | undefined;
  readonly sceneRevision: string | bigint | undefined;
  readonly styleEnvironment: StyleEnvironment;
  readonly theme: StyleTheme | undefined;
  readonly themeProfileHash: string | undefined;
  readonly viewport: LayoutViewport;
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
    // Admission creates a frozen JSON snapshot. Never traverse the caller's
    // object again: proxies or concurrent mutation must not change a frame
    // after validation has established its limits and references.
    const admittedScene = admittedSceneSnapshot(admitted.value);
    const renderOptions = snapshotRenderOptions(options);
    const styleEnvironmentResult = resolveStyleEnvironment(
      renderOptions.styleEnvironment,
      renderOptions.theme?.colorDepth,
    );
    if (!styleEnvironmentResult.ok) return styleEnvironmentResult;
    const styleEnvironment = styleEnvironmentResult.value;
    const themeResult = resolveTheme(renderOptions.theme, styleEnvironment);
    if (!themeResult.ok) return themeResult;
    const theme = themeResult.value;
    const profile = getUnicodeProfile(renderOptions.profile);
    const nodes = new Map<string, SceneNode>(
      admittedScene.nodes.map((node) => [node.id, node] as const),
    );
    const parents = mapNodeParents(admittedScene);
    const layers = computeNodeLayers(admittedScene, nodes);
    const layout = solveSceneLayout(
      admittedScene,
      nodes,
      profile.id,
      renderOptions.viewport,
      layers,
    );
    if (!layout.ok) return layout;

    // A visible overflow descendant can escape a zero-sized ancestor.  Do not
    // retain that ancestor as the hit owner: interaction targets only include
    // visible placements, so the resulting owner would be impossible to
    // dispatch to.  Rebuild ownership over visible nodes and bypass clipped
    // ancestors while preserving the nearest visible actionable owner.
    const hitOwners = buildVisibleHitOwners(nodes, parents, layout.value);

    const styles = collectStyles(layout.value, nodes, styleEnvironment, theme);
    const spans = attachBackgroundHitOwners(
      composeSceneSpans(
        layout.value,
        nodes,
        profile.id,
        renderOptions.viewport,
        styles.ids,
        layers,
        hitOwners,
        styleEnvironment,
        theme,
      ),
      hitOwners,
    );
    const frame = composeCellFrame({
      columns: renderOptions.viewport.columns,
      cursor: renderOptions.cursor,
      frameId: renderOptions.frameId ?? admittedScene.revision,
      links: [],
      rows: renderOptions.viewport.rows,
      sceneRevision: renderOptions.sceneRevision ?? admittedScene.revision,
      spans,
      styles: styles.records,
      themeProfileHash:
        renderOptions.themeProfileHash ?? resolvedThemeProfileHash(theme, styleEnvironment),
      unicodeProfileHash: profile.hash,
    });
    if (!frame.ok) return frame;
    const interactions = buildSceneRenderInteraction(
      admittedScene,
      layout.value,
      nodes,
      layers,
      hitOwners,
    );
    const accessibility = buildAccessibility(
      admittedScene,
      layout.value,
      nodes,
      renderOptions.focusedNodeId,
      frame.value.sceneRevision,
    );
    if (!accessibility.ok) return accessibility;
    return contractSuccess(
      Object.freeze({
        accessibility: accessibility.value,
        bindings: interactions.bindings,
        commandTargets: interactions.commandTargets,
        frame: frame.value,
        focusOrder: interactions.focusOrder,
        focusScopes: interactions.focusScopes,
        hitRegions: interactions.hitRegions,
        layout: layout.value,
        parents: interactions.parents,
        styleEnvironment,
        theme,
        targets: interactions.targets,
      }),
    );
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

export const renderSceneFrame = renderScene;
export const renderSceneSnapshot = renderScene;

function buildVisibleHitOwners(
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
  layout: LayoutResult,
): ReadonlyMap<string, string | null> {
  const visibleIds = new Set(
    layout.placements
      .filter((placement) => placement.visible && placement.clippedRect !== null)
      .map((placement) => placement.id),
  );
  const visibleNodes = new Map<string, SceneNode>();
  for (const [nodeId, node] of nodes) {
    if (visibleIds.has(nodeId)) visibleNodes.set(nodeId, node);
  }
  const visibleParents = new Map<string, string>();
  for (const nodeId of visibleNodes.keys()) {
    let parentId = parents.get(nodeId);
    while (parentId !== undefined && !visibleNodes.has(parentId)) {
      parentId = parents.get(parentId);
    }
    if (parentId !== undefined) visibleParents.set(nodeId, parentId);
  }
  return buildHitOwners(visibleNodes, visibleParents);
}

function snapshotRenderOptions(options: SceneRenderOptions): RenderOptionsSnapshot {
  const viewport = options.viewport;
  const cursor = options.cursor;
  return Object.freeze({
    cursor:
      cursor === undefined || cursor === null
        ? null
        : Object.freeze({
            column: cursor.column,
            row: cursor.row,
            shape: cursor.shape,
            visible: cursor.visible,
          }),
    focusedNodeId: options.focusedNodeId ?? null,
    frameId: options.frameId,
    profile: options.profile,
    sceneRevision: options.sceneRevision,
    styleEnvironment:
      options.styleEnvironment === undefined
        ? Object.freeze({})
        : Object.freeze({
            ascii: options.styleEnvironment.ascii,
            colorDepth: options.styleEnvironment.colorDepth,
            colorScheme: options.styleEnvironment.colorScheme,
            mouse: options.styleEnvironment.mouse,
            noColor: options.styleEnvironment.noColor,
            reducedMotion: options.styleEnvironment.reducedMotion,
          }),
    theme: options.theme,
    themeProfileHash: options.themeProfileHash,
    viewport: Object.freeze({ columns: viewport.columns, rows: viewport.rows }),
  });
}
