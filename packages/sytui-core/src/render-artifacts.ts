import type { ActionBinding, SceneNode, SceneSnapshot } from "@sytui/spec";

import {
  buildInteractionArtifacts,
  mapNodeParents,
  type InteractionArtifacts,
} from "./render-interaction.ts";
import { type LayoutResult } from "./layout.ts";
import {
  type CommandDefinition,
  type FocusScopeDefinition,
  type HitRegion,
  type InteractionTarget,
  type VisualLayer,
} from "./interaction.ts";
import { layerForNode } from "./render-layout.ts";

const MAX_COMMAND_ID_LENGTH = 128;

export interface SceneRenderParent {
  readonly childId: bigint;
  readonly parentId: bigint | null;
}

export interface SceneRenderCommandTarget {
  /** The command ID registered in the interaction command registry. */
  readonly commandId: string;
  /** The command ID authored in the scene's ActionBinding. */
  readonly semanticCommandId: string;
  readonly actionId: bigint;
  readonly nodeId: bigint;
}

export interface SceneRenderInteraction {
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets: readonly SceneRenderCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegion[];
  readonly parents: readonly SceneRenderParent[];
  readonly targets: readonly InteractionTarget[];
}

export function buildSceneRenderInteraction(
  scene: SceneSnapshot,
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
  hitOwners: ReadonlyMap<string, string | null>,
): SceneRenderInteraction {
  const interaction = buildInteractionArtifacts(layout, nodes, layers, hitOwners);
  const parents = mapNodeParents(scene);
  const targets = buildTargets(scene, interaction, nodes, layers, parents);
  const commands = buildCommandDefinitions(scene, layers);
  return Object.freeze({
    bindings: commands.bindings,
    commandTargets: commands.commandTargets,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: interaction.hitRegions,
    parents: buildParentRecords(scene, parents),
    targets,
  });
}

function buildTargets(
  scene: SceneSnapshot,
  interaction: InteractionArtifacts,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
  parents: ReadonlyMap<string, string>,
): readonly InteractionTarget[] {
  const regions = new Map<string, HitRegion>();
  for (const region of interaction.hitRegions) {
    if (!regions.has(region.targetId.toString(10)))
      regions.set(region.targetId.toString(10), region);
  }
  const focusable = new Set<string>(interaction.focusOrder.map((nodeId) => nodeId.toString(10)));
  return Object.freeze(
    scene.nodes.map((node) => {
      const nodeId = BigInt(node.id);
      const region = regions.get(node.id);
      const visible = isVisibleRegion(region);
      return Object.freeze({
        disabled: node.style.interaction.disabled,
        focusable: visible && focusable.has(node.id),
        layer: region?.layer ?? layerForNode(nodes.get(node.id), layers),
        nodeId,
        parentId: parentIdFor(node.id, parents),
        pointerEvents: region?.pointerEvents ?? node.style.interaction.pointerEvents,
        visible,
      });
    }),
  );
}

function buildParentRecords(
  scene: SceneSnapshot,
  parents: ReadonlyMap<string, string>,
): readonly SceneRenderParent[] {
  return Object.freeze(
    scene.nodes.map((node) =>
      Object.freeze({ childId: BigInt(node.id), parentId: parentIdFor(node.id, parents) }),
    ),
  );
}

function parentIdFor(nodeId: string, parents: ReadonlyMap<string, string>): bigint | null {
  const parent = parents.get(nodeId);
  return parent === undefined ? null : BigInt(parent);
}

function isVisibleRegion(region: HitRegion | undefined): boolean {
  return (
    region !== undefined &&
    region.visible &&
    region.rect.width > 0 &&
    region.rect.height > 0 &&
    (region.clipRect === null ||
      region.clipRect === undefined ||
      (region.clipRect.width > 0 && region.clipRect.height > 0))
  );
}

function buildCommandDefinitions(
  scene: SceneSnapshot,
  layers: ReadonlyMap<string, VisualLayer>,
): Readonly<{
  readonly bindings: readonly CommandDefinition[];
  readonly commandTargets: readonly SceneRenderCommandTarget[];
}> {
  const usedIds = new Set<string>();
  const definitions: CommandDefinition[] = [];
  const commandTargets: SceneRenderCommandTarget[] = [];
  for (const node of scene.nodes) {
    for (const binding of node.bindings) {
      const id = uniqueCommandId(binding, node.id, usedIds);
      definitions.push(commandDefinition(node, binding, id, layers));
      commandTargets.push(
        Object.freeze({
          actionId: BigInt(binding.actionId),
          commandId: id,
          nodeId: BigInt(node.id),
          semanticCommandId: binding.commandId,
        }),
      );
    }
  }
  return Object.freeze({
    bindings: Object.freeze(definitions),
    commandTargets: Object.freeze(commandTargets),
  });
}

function uniqueCommandId(binding: ActionBinding, nodeId: string, usedIds: Set<string>): string {
  if (!usedIds.has(binding.commandId)) {
    usedIds.add(binding.commandId);
    return binding.commandId;
  }

  const scoped = `${binding.commandId}@${nodeId}.${binding.actionId}`;
  const fallback = `sytui@${nodeId}.${binding.actionId}`;
  const base = scoped.length <= MAX_COMMAND_ID_LENGTH ? scoped : fallback;
  let candidate = base;
  let ordinal = 2;
  while (usedIds.has(candidate)) {
    const suffix = `.${ordinal}`;
    candidate =
      base.length + suffix.length <= MAX_COMMAND_ID_LENGTH
        ? `${base}${suffix}`
        : `${fallback}${suffix}`;
    ordinal += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function commandDefinition(
  node: SceneNode,
  binding: ActionBinding,
  id: string,
  layers: ReadonlyMap<string, VisualLayer>,
): CommandDefinition {
  const layer = layerForNode(node, layers);
  return Object.freeze({
    actionId: BigInt(binding.actionId),
    disabled: binding.disabled || node.style.interaction.disabled,
    id,
    contextDomain: binding.commandId,
    pointerRoutes: Object.freeze(
      binding.pointerRoutes.map((route) =>
        Object.freeze({ gesture: route.gesture, button: route.button }),
      ),
    ),
    source: layer === "modal" ? "modal-scope" : "focused-component",
    targetId: BigInt(node.id),
    title: binding.title,
    keyboardRoutes: Object.freeze(
      binding.keyboardRoutes.map((route) =>
        Object.freeze({
          keys: Object.freeze(route.keys.map((key) => Object.freeze({ key }))),
        }),
      ),
    ),
  });
}
