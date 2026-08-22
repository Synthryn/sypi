import {
  MAX_INTERACTION_DEPTH,
  type EventDispatcher,
  type FocusManager,
  type FocusScopeDefinition,
  type InteractionTarget,
} from "@sytui/core";

type FocusLookup = Pick<FocusManager, "allowsNode" | "state">;
type TargetLookup = Pick<EventDispatcher, "getTarget">;

export interface PointerAuthorizationScopes {
  readonly focusScopes: readonly FocusScopeDefinition[];
  readonly targets: readonly InteractionTarget[];
}

interface ActiveModalTree {
  readonly boundaries: ReadonlySet<bigint>;
  readonly inertBoundaries: ReadonlySet<bigint>;
}

/**
 * Permit a hit target only when it belongs to the currently active modal tree.
 * Modal focus roots also authorize their non-focusable backdrop descendants.
 */
export function isPointerTargetAllowed(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  targetId: bigint,
  ownerId: bigint,
  scopes?: PointerAuthorizationScopes,
): boolean {
  if (dispatcher.getTarget(targetId) === undefined || dispatcher.getTarget(ownerId) === undefined) {
    return false;
  }
  if (!isOwnerForTarget(dispatcher, targetId, ownerId)) return false;
  const activeTree = activeModalTree(focus, dispatcher, scopes);
  if (activeTree !== undefined) {
    if (activeTree === null) return false;
    return (
      belongsToActiveTree(focus, dispatcher, activeTree, targetId) &&
      belongsToActiveTree(focus, dispatcher, activeTree, ownerId)
    );
  }
  return (
    isInActiveModalTree(focus, dispatcher, targetId) &&
    isInActiveModalTree(focus, dispatcher, ownerId)
  );
}

function activeModalTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  scopes: PointerAuthorizationScopes | undefined,
): ActiveModalTree | null | undefined {
  const activeScopeId = focus.state.modalScopeIds.at(-1);
  if (activeScopeId === undefined) return undefined;
  if (scopes === undefined) return undefined;
  const scopesById = new Map<string, FocusScopeDefinition>(
    scopes.focusScopes.map((scope) => [scope.id, scope]),
  );
  const activeScope = scopesById.get(activeScopeId);
  if (activeScope === undefined || activeScope.modal !== true) return null;
  const targets = new Map<string, InteractionTarget>(
    scopes.targets.map((target) => [target.nodeId.toString(10), target]),
  );
  const activeBoundaries = modalScopeBoundaries(activeScope, scopesById, dispatcher, targets);
  if (activeBoundaries === null) return null;
  const inertBoundaries = new Set<bigint>();
  for (const scope of scopes.focusScopes) {
    if (
      scope.id === activeScope.id ||
      scope.modal !== true ||
      !isDescendantScope(scope.id, activeScope.id, scopesById)
    ) {
      continue;
    }
    const boundaries = modalScopeBoundaries(scope, scopesById, dispatcher, targets);
    if (boundaries === null) return null;
    for (const boundary of boundaries) {
      if (activeBoundaries.has(boundary)) return null;
      inertBoundaries.add(boundary);
    }
  }
  return Object.freeze({ boundaries: activeBoundaries, inertBoundaries });
}

function modalScopeBoundaries(
  scope: FocusScopeDefinition,
  scopes: ReadonlyMap<string, FocusScopeDefinition>,
  dispatcher: TargetLookup,
  targets: ReadonlyMap<string, InteractionTarget>,
): ReadonlySet<bigint> | null {
  const parentScope =
    scope.parentId === undefined || scope.parentId === null
      ? undefined
      : scopes.get(scope.parentId);
  if (scope.parentId !== undefined && scope.parentId !== null && parentScope === undefined) {
    return null;
  }
  if (parentScope?.modal === true && parentScope.nodeIds.length === 0) return null;
  const parentNodes = new Set<bigint>(parentScope?.nodeIds ?? []);
  const boundaries = new Set<bigint>();
  for (const nodeId of scope.nodeIds) {
    const boundary = modalBoundary(nodeId, parentNodes, dispatcher, targets);
    if (boundary === null) return null;
    boundaries.add(boundary);
  }
  return boundaries.size === 0 ? null : boundaries;
}

function isDescendantScope(
  scopeId: string,
  ancestorId: string,
  scopes: ReadonlyMap<string, FocusScopeDefinition>,
): boolean {
  const seen = new Set<string>();
  let current = scopes.get(scopeId)?.parentId ?? null;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (current === ancestorId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    const scope = scopes.get(current);
    if (scope === undefined) return false;
    current = scope.parentId ?? null;
    depth += 1;
  }
  return false;
}

function modalBoundary(
  nodeId: bigint,
  parentNodes: ReadonlySet<bigint>,
  dispatcher: TargetLookup,
  targets: ReadonlyMap<string, InteractionTarget>,
): bigint | null {
  const chain: bigint[] = [];
  const seen = new Set<bigint>();
  let current: bigint | null = nodeId;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (seen.has(current)) return null;
    seen.add(current);
    chain.push(current);
    const target = dispatcher.getTarget(current);
    if (target === undefined) return null;
    current = target.parentId;
    depth += 1;
  }
  if (current !== null) return null;
  const candidates = chain.filter((candidate) => {
    const target = targets.get(candidate.toString(10)) ?? dispatcher.getTarget(candidate);
    return target?.layer === "modal";
  });
  for (const candidate of candidates.toReversed()) {
    if (
      ![...parentNodes].some((parentNodeId) =>
        isOwnerForTarget(dispatcher, parentNodeId, candidate),
      )
    ) {
      return candidate;
    }
  }
  return null;
}

function belongsToActiveTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  tree: ActiveModalTree,
  nodeId: bigint,
): boolean {
  const seen = new Set<bigint>();
  let current: bigint | null = nodeId;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (seen.has(current)) return false;
    seen.add(current);
    const target = dispatcher.getTarget(current);
    if (target === undefined) return false;
    if (tree.inertBoundaries.has(current)) return false;
    if (target.layer === "modal" && target.focusable && !focus.allowsNode(current)) return false;
    if (tree.boundaries.has(current)) return true;
    current = target.parentId;
    depth += 1;
  }
  return false;
}

function isOwnerForTarget(dispatcher: TargetLookup, targetId: bigint, ownerId: bigint): boolean {
  const seen = new Set<bigint>();
  let current: bigint | null = targetId;
  let depth = 0;
  while (current !== null && depth < MAX_INTERACTION_DEPTH) {
    if (current === ownerId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = dispatcher.getTarget(current)?.parentId ?? null;
    depth += 1;
  }
  return false;
}

function isInActiveModalTree(
  focus: FocusLookup,
  dispatcher: TargetLookup,
  nodeId: bigint | null,
  depth = 0,
): boolean {
  if (nodeId === null || depth >= MAX_INTERACTION_DEPTH) return false;
  const target = dispatcher.getTarget(nodeId);
  if (target === undefined) return false;
  if (focus.allowsNode(nodeId)) return true;
  if (target.layer === "modal" && target.focusable) return false;
  return isInActiveModalTree(focus, dispatcher, target.parentId, depth + 1);
}
