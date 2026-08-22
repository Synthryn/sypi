import {
  type AccessibilitySnapshot,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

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
import { layerForNode } from "./render-layout.ts";
import { type LayoutResult } from "./layout.ts";
import { textForNode } from "./render-shared.ts";

const DECIMAL_ID_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;

export function mapNodeParents(scene: SceneSnapshot): ReadonlyMap<string, string> {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const childId of node.children) {
      if (!parents.has(childId)) parents.set(childId, node.id);
    }
  }
  return parents;
}

export interface InteractionArtifacts {
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly hitRegions: readonly HitRegion[];
}

export function buildInteractionArtifacts(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
  hitOwners: ReadonlyMap<string, string | null>,
): InteractionArtifacts {
  const focusOrder: bigint[] = [];
  const rootFocus: bigint[] = [];
  const modalFocus: bigint[] = [];
  const hitRegions: HitRegion[] = [];
  let hasModalLayer = false;
  const parents = mapNodeParentsFromNodes(nodes);
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (node === undefined || !placement.visible || placement.clippedRect === null) continue;
    const layer = layerForNode(node, layers);
    if (layer === "modal") hasModalLayer = true;
    const targetId = parseDecimalId(node.id);
    const hitOwner = hitOwners.get(node.id) ?? null;
    if (hitOwner !== null && !isDeclaredHitOwner(node.id, hitOwner, parents)) {
      throw new Error(`hit owner ${hitOwner} is not an ancestor of target ${node.id}`);
    }
    const blocksBackground =
      layer === "modal" &&
      placement.isOverlay &&
      hitOwner === null &&
      !node.style.interaction.disabled;
    const rect = interactionRect(placement.rect);
    const clippedRect = interactionRect(placement.clippedRect);
    if (node.style.interaction.focusable && !node.style.interaction.disabled) {
      focusOrder.push(targetId);
      if (layer === "modal") modalFocus.push(targetId);
      else rootFocus.push(targetId);
    }
    // Scroll offsets are applied while laying out descendants. Translating a
    // scroll-area's own region again would make its visible hit box drift.
    hitRegions.push(
      Object.freeze({
        clipRect: clippedRect,
        disabled: node.style.interaction.disabled,
        layer,
        ownerId: hitOwner === null ? targetId : parseDecimalId(hitOwner),
        ownerSpan: clippedRect,
        paintOrder: visualLayerRank(layer) * 1_000_000 + placement.sourceOrder,
        pointerEvents: blocksBackground
          ? "auto"
          : hitOwner === null
            ? "none"
            : node.style.interaction.pointerEvents,
        rect,
        targetId,
        visible: true,
      }),
    );
  }
  const scopes: FocusScopeDefinition[] = [
    Object.freeze({ id: "root", nodeIds: Object.freeze(rootFocus) }),
  ];
  if (hasModalLayer) {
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

function mapNodeParentsFromNodes(
  nodes: ReadonlyMap<string, SceneNode>,
): ReadonlyMap<string, string> {
  const parents = new Map<string, string>();
  for (const node of nodes.values()) {
    for (const childId of node.children) {
      if (!parents.has(childId)) parents.set(childId, node.id);
    }
  }
  return parents;
}

function isDeclaredHitOwner(
  targetId: string,
  ownerId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const seen = new Set<string>();
  let current: string | undefined = targetId;
  while (current !== undefined) {
    if (current === ownerId) return true;
    if (seen.has(current)) throw new Error(`scene parent cycle at ${current}`);
    seen.add(current);
    current = parents.get(current);
  }
  return false;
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

export function buildAccessibility(
  scene: SceneSnapshot,
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  focusedNodeId: string | bigint | null,
  revision: string | bigint = scene.revision,
): ContractResult<AccessibilitySnapshot> {
  const parents = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) parents.set(child, node.id);
  }
  const semanticIds = new Set<string>(
    scene.nodes.filter((node) => node.semantics !== null).map((node) => node.id),
  );
  const placements = new Map<string, LayoutResult["placements"][number]>(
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
    const state = accessibilityState(node);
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
      state,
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
    revision: parseDecimalId(normalizeRevision(revision)),
    sessionGeneration: parseDecimalId(scene.sessionGeneration),
  });
}

function normalizeRevision(value: string | bigint): string {
  if (typeof value === "bigint") {
    if (value < 0n) throw new Error("scene revision must be non-negative");
    return value.toString(10);
  }
  return value;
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
  const disabled = accessibilityState(node).disabled;
  if (disabled) return Object.freeze(actions);
  if (node.bindings.some(isAccessibleActionableBinding)) actions.push("activate");
  if (node.style.interaction.focusable) actions.push("focus");
  if (node.props.kind === "input") actions.push("set-value");
  return Object.freeze([...new Set<AccessibilityAction>(actions)]);
}

function isAccessibleActionableBinding(binding: SceneNode["bindings"][number]): boolean {
  return (
    !binding.disabled && (binding.keyboardRoutes.length > 0 || binding.pointerRoutes.length > 0)
  );
}

function accessibilityState(node: SceneNode): AccessibilitySourceNode["state"] {
  const source = node.semantics?.state;
  if (source === undefined) {
    return Object.freeze({
      checked: null,
      disabled: node.style.interaction.disabled,
      expanded: null,
      selected: false,
    });
  }
  return Object.freeze({
    checked: source.checked,
    disabled: source.disabled || node.style.interaction.disabled,
    expanded: source.expanded,
    selected: source.selected,
  });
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

export function buildHitOwners(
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
