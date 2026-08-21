import {
  contractSuccess,
  sha256Text,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import { composeCellFrame, type CellFrameCursorInput } from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { getUnicodeProfile, type UnicodeProfileId } from "./unicode.ts";
import { normalizeSceneCandidate } from "./scene-admission.ts";
import { collectStyles, composeSceneSpans } from "./render-composition.ts";
import { computeNodeLayers, solveSceneLayout } from "./render-layout.ts";
import { buildAccessibility, buildHitOwners, mapNodeParents } from "./render-interaction.ts";
import { buildSceneRenderInteraction, type SceneRenderInteraction } from "./render-artifacts.ts";
import { attachBackgroundHitOwners } from "./render-pipeline-spans.ts";
import { renderFailure } from "./render-shared.ts";

const DEFAULT_THEME_PROFILE_HASH = sha256Text("sytui.theme.adaptive-terminal-default");

export interface SceneRenderOptions {
  readonly viewport: LayoutViewport;
  readonly profile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly frameId?: string | bigint;
  readonly sceneRevision?: string | bigint;
  readonly cursor?: CellFrameCursorInput | null;
  readonly focusedNodeId?: string | bigint | null;
}

export interface SceneRenderResult extends SceneRenderInteraction {
  readonly accessibility: AccessibilitySnapshot;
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
    const nodes = new Map<string, SceneNode>(scene.nodes.map((node) => [node.id, node] as const));
    const parents = mapNodeParents(scene);
    const hitOwners = buildHitOwners(nodes, parents);
    const layers = computeNodeLayers(scene, nodes);
    const layout = solveSceneLayout(scene, nodes, profile.id, options.viewport, layers);
    if (!layout.ok) return layout;

    const styles = collectStyles(layout.value, nodes);
    const spans = attachBackgroundHitOwners(
      composeSceneSpans(
        layout.value,
        nodes,
        profile.id,
        options.viewport,
        styles.ids,
        layers,
        hitOwners,
      ),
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
    const interactions = buildSceneRenderInteraction(scene, layout.value, nodes, layers, hitOwners);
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
        bindings: interactions.bindings,
        commandTargets: interactions.commandTargets,
        frame: frame.value,
        focusOrder: interactions.focusOrder,
        focusScopes: interactions.focusScopes,
        hitRegions: interactions.hitRegions,
        layout: layout.value,
        parents: interactions.parents,
        targets: interactions.targets,
      }),
    );
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

export const renderSceneFrame = renderScene;
export const renderSceneSnapshot = renderScene;
