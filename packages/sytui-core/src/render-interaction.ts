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
const LEGACY_MODAL_OVERLAY_ID = "__modal";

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

interface ModalScopeAccumulator {
  readonly overlayId: string;
  readonly nodeIds: bigint[];
  readonly sourceOrder: number;
}

export function buildInteractionArtifacts(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  layers: ReadonlyMap<string, VisualLayer>,
  hitOwners: ReadonlyMap<string, string | null>,
): InteractionArtifacts {
  const focusOrder: bigint[] = [];
  const rootFocus: bigint[] = [];
  const hitRegions: HitRegion[] = [];
  const parents = mapNodeParentsFromNodes(nodes);
  const modalScopes = new Map<string, ModalScopeAccumulator>();
  for (const placement of layout.placements) {
    const node = nodes.get(placement.id);
    if (node === undefined || !placement.visible || placement.clippedRect === null) continue;
    const layer = layerForNode(node, layers);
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
    recordFocusNode(
      node,
      targetId,
      layer,
      placement.sourceOrder,
      nodes,
      parents,
      focusOrder,
      rootFocus,
      modalScopes,
    );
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
  const orderedModalScopes = [...modalScopes.values()].toSorted(
    (left, right) => left.sourceOrder - right.sourceOrder,
  );
  const scopes: FocusScopeDefinition[] = [
    Object.freeze({
      id: "root",
      nodeIds: Object.freeze(rootFocus),
      ...(orderedModalScopes.length < 2 ? {} : { inert: true }),
    }),
  ];
  const scopeIds = new Map<string, string>();
  for (const modal of orderedModalScopes) {
    scopeIds.set(modal.overlayId, modalScopeId(modal.overlayId, orderedModalScopes.length));
  }
  for (const [index, modal] of orderedModalScopes.entries()) {
    const parentOverlayId = nearestModalOverlayParent(modal.overlayId, parents, modalScopes);
    const parentId = parentOverlayId === undefined ? "root" : (scopeIds.get(parentOverlayId) ?? "");
    if (parentId === "") {
      throw new Error(`modal overlay ${modal.overlayId} has no registered parent scope`);
    }
    const parent =
      parentOverlayId === undefined ? rootFocus : (modalScopes.get(parentOverlayId)?.nodeIds ?? []);
    const invokerId = parent[0] ?? null;
    scopes.push(
      Object.freeze({
        id:
          scopeIds.get(modal.overlayId) ?? modalScopeId(modal.overlayId, orderedModalScopes.length),
        modal: true,
        nodeIds: Object.freeze(modal.nodeIds),
        parentId,
        ...(orderedModalScopes.length < 2
          ? {}
          : { inert: index !== orderedModalScopes.length - 1 }),
        ...(orderedModalScopes.length < 2 || invokerId === null ? {} : { invokerId }),
      }),
    );
  }
  validateModalScopeReferences(scopes);
  return Object.freeze({
    focusOrder: Object.freeze(focusOrder),
    focusScopes: Object.freeze(scopes),
    hitRegions: Object.freeze(hitRegions),
  });
}

function recordFocusNode(
  node: SceneNode,
  targetId: bigint,
  layer: VisualLayer,
  sourceOrder: number,
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
  focusOrder: bigint[],
  rootFocus: bigint[],
  modalScopes: Map<string, ModalScopeAccumulator>,
): void {
  const focusable = node.style.interaction.focusable && !node.style.interaction.disabled;
  if (focusable) focusOrder.push(targetId);
  if (layer !== "modal") {
    if (focusable) rootFocus.push(targetId);
    return;
  }
  const overlayId = modalOverlayIdFor(node.id, nodes, parents);
  const scope = modalScopeFor(modalScopes, overlayId, sourceOrder);
  if (focusable) scope.nodeIds.push(targetId);
}

function modalScopeFor(
  scopes: Map<string, ModalScopeAccumulator>,
  overlayId: string,
  sourceOrder: number,
): ModalScopeAccumulator {
  const current = scopes.get(overlayId);
  if (current !== undefined) return current;
  const created: ModalScopeAccumulator = { nodeIds: [], overlayId, sourceOrder };
  scopes.set(overlayId, created);
  return created;
}

function modalScopeId(overlayId: string, count: number): string {
  if (overlayId === LEGACY_MODAL_OVERLAY_ID || count === 1) return "modal";
  return `modal:${overlayId}`;
}

function modalOverlayIdFor(
  nodeId: string,
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
): string {
  return nearestModalOverlayId(nodeId, nodes, parents) ?? LEGACY_MODAL_OVERLAY_ID;
}

function nearestModalOverlayId(
  nodeId: string,
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
): string | undefined {
  const seen = new Set<string>();
  let current: string | undefined = nodeId;
  while (current !== undefined) {
    if (seen.has(current)) throw new Error(`scene parent cycle at ${current}`);
    seen.add(current);
    const node = nodes.get(current);
    if (node?.props.kind === "overlay" && node.props.layer === "modal") return current;
    current = parents.get(current);
  }
  return undefined;
}

function nearestModalOverlayParent(
  overlayId: string,
  parents: ReadonlyMap<string, string>,
  modalScopes: ReadonlyMap<string, ModalScopeAccumulator>,
): string | undefined {
  const seen = new Set<string>();
  let current = parents.get(overlayId);
  while (current !== undefined) {
    if (seen.has(current)) throw new Error(`scene parent cycle at ${current}`);
    seen.add(current);
    if (modalScopes.has(current)) return current;
    current = parents.get(current);
  }
  return undefined;
}

function validateModalScopeReferences(scopes: readonly FocusScopeDefinition[]): void {
  const byId = new Map<string, FocusScopeDefinition>(scopes.map((scope) => [scope.id, scope]));
  const nodeOwners = new Map<string, string>();
  for (const scope of scopes) {
    for (const nodeId of scope.nodeIds) {
      const key = nodeId.toString(10);
      if (!nodeOwners.has(key)) nodeOwners.set(key, scope.id);
    }
  }
  for (const scope of scopes) {
    if (scope.parentId !== undefined && scope.parentId !== null && !byId.has(scope.parentId)) {
      throw new Error(`focus scope ${scope.id} references missing parent ${scope.parentId}`);
    }
    if (scope.invokerId === undefined || scope.invokerId === null) continue;
    const invokerKey = scope.invokerId.toString(10);
    if (!nodeOwners.has(invokerKey)) {
      throw new Error(`focus scope ${scope.id} references missing invoker ${invokerKey}`);
    }
    if (
      scope.parentId !== undefined &&
      scope.parentId !== null &&
      !byId.get(scope.parentId)?.nodeIds.some((nodeId) => nodeId.toString(10) === invokerKey)
    ) {
      throw new Error(`focus scope ${scope.id} invoker ${invokerKey} is outside its parent`);
    }
  }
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
