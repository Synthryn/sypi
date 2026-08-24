import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  validateSceneNode,
  type JsonObject,
  type JsonValue,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import { admittedSceneSnapshot, type NormalizedScene } from "./scene-admission.ts";
import { snapshotRenderOptions } from "./render-pipeline-options.ts";
import {
  createDirtySceneRenderReusePlan,
  sceneIdentityLayoutKey,
  type SceneRenderIdentity,
  type SceneRenderReusePlan,
} from "./render-pipeline-reuse.ts";
import {
  normalizeDirtyBaseRevision,
  normalizeDirtyNodeIds,
} from "./render-pipeline-delta-utils.ts";
import type { SceneRenderCacheState } from "./render-pipeline-cache.ts";
import type { SceneRenderOptions } from "./render-pipeline.ts";

const UINT64_MAX = 18_446_744_073_709_551_615n;
// Clean-node identity is the proof that an immutable dirty hint is complete.
// Keep that proof bounded; larger scenes use ordinary complete admission.
const MAX_DIRTY_DELTA_SOURCE_NODES = 1_024;
const SCENE_SNAPSHOT_WRAPPER_KEYS = new Set<string>([
  "baseRevision",
  "nodes",
  "revision",
  "roots",
  "sessionGeneration",
  "spec",
  "surfaces",
]);

export type DirtySceneAdmissionAttempt =
  | Readonly<{ readonly kind: "none" }>
  | Readonly<{ readonly kind: "rejected" }>
  | Readonly<{
      readonly kind: "accepted";
      readonly identity: SceneRenderIdentity;
      readonly layoutKey: string;
      readonly normalized: NormalizedScene;
      readonly plan: SceneRenderReusePlan;
      readonly sceneHash: string;
    }>;

interface DirtyDeltaBase {
  readonly context: NonNullable<ReturnType<SceneRenderCacheState["reusableContexts"]["get"]>>;
  readonly dirtyNodeIds: readonly string[];
  readonly identity: SceneRenderIdentity;
  readonly layoutKey: string;
  readonly sourceNodes: readonly SceneNode[];
}

interface DirtyDeltaCandidates {
  readonly hashes: ReadonlyMap<string, string>;
  readonly nodes: ReadonlyMap<string, SceneNode>;
  readonly values: ReadonlyMap<string, JsonValue>;
}

/**
 * Try the bounded immutable-scene delta path. Any uncertainty intentionally
 * returns a rejection so the caller can perform ordinary complete admission.
 */
export function attemptDirtySceneAdmission(
  scene: SceneSnapshot,
  options: SceneRenderOptions,
  state: SceneRenderCacheState,
): DirtySceneAdmissionAttempt {
  if (options.dirtyNodeIds === undefined) return { kind: "none" };
  const base = resolveDirtyDeltaBase(scene, options, state);
  if (base === null) return { kind: "rejected" };
  const sourceNodeIndexById = base.context.sourceNodeIndexById;
  if (sourceNodeIndexById === undefined) return { kind: "rejected" };
  const candidates = validateDirtyCandidates(scene, base);
  if (candidates === null) return { kind: "rejected" };

  const admitted = patchNormalizedScene(
    base.identity.normalized,
    scene,
    base.sourceNodes,
    sourceNodeIndexById,
    candidates.nodes,
    candidates.values,
  );
  if (admitted === null) return { kind: "rejected" };
  const sceneHash = dirtySceneCacheKey(base.identity, scene, candidates.hashes);
  const normalized = Object.freeze({ ...admitted, semanticHash: sceneHash });
  const admittedScene = admittedSceneSnapshot(normalized);
  const plan = createDirtySceneRenderReusePlan(
    base.context,
    scene,
    admittedScene,
    base.dirtyNodeIds,
  );
  if (plan === undefined) return { kind: "rejected" };
  return {
    kind: "accepted",
    identity: base.identity,
    layoutKey: base.layoutKey,
    normalized,
    plan,
    sceneHash,
  };
}

function resolveDirtyDeltaBase(
  scene: SceneSnapshot,
  options: SceneRenderOptions,
  state: SceneRenderCacheState,
): DirtyDeltaBase | null {
  try {
    const dirtyNodeIds = normalizeDirtyNodeIds(options.dirtyNodeIds);
    if (dirtyNodeIds === null || dirtyNodeIds === undefined) return null;
    const dirtyBaseRevision = normalizeDirtyBaseRevision(options.dirtyBaseRevision);
    if (options.dirtyBaseRevision !== undefined && dirtyBaseRevision === undefined) return null;
    if (!isFrozenSceneWrapper(scene) || !isSafeRevision(scene.sessionGeneration)) return null;
    const baseRevision =
      options.dirtyBaseRevision === undefined
        ? normalizeDirtyBaseRevision(scene.baseRevision)
        : dirtyBaseRevision;
    if (baseRevision === undefined || baseRevision === null) return null;
    if (scene.baseRevision !== baseRevision || !isSafeRevision(scene.revision)) return null;
    const identity = state.revisionIdentities.get(
      revisionIdentityKey(scene.sessionGeneration, baseRevision),
    );
    if (identity === undefined || identity.sessionGeneration !== scene.sessionGeneration)
      return null;
    const sourceScene = admittedSceneSnapshot(identity.normalized);
    if (
      identity.sourceRevision !== baseRevision ||
      !sameSpec(identity.sourceSpec, scene.spec) ||
      !sameTopology(identity, scene)
    ) {
      return null;
    }
    const sourceSnapshot = snapshotRenderOptions(options, sourceScene);
    const sourceLayoutKey = sceneIdentityLayoutKey(identity, sourceSnapshot);
    const context = state.reusableContexts.get(sourceLayoutKey);
    const sourceNodes = context?.sourceNodes;
    if (
      context === undefined ||
      sourceNodes === undefined ||
      context.sourceNodeIndexById === undefined
    ) {
      return null;
    }
    if (scene.nodes.length !== sourceNodes.length) return null;
    if (sourceNodes.length > MAX_DIRTY_DELTA_SOURCE_NODES) return null;
    const dirtySet = new Set<string>(dirtyNodeIds);
    for (let index = 0; index < sourceNodes.length; index += 1) {
      const current = scene.nodes[index];
      const previous = sourceNodes[index];
      if (current === undefined || previous === undefined) return null;
      if (current !== previous && !dirtySet.has(previous.id)) return null;
    }
    // The cache assigns the next identity immediately after this admission
    // returns. Use that identity's key for the newly rendered context so the
    // next delta can follow the same lineage without a full layout admission.
    const nextIdentity = Object.freeze({ ...identity, id: state.nextIdentityId });
    const layoutKey = sceneIdentityLayoutKey(nextIdentity, sourceSnapshot);
    return { context, dirtyNodeIds, identity, layoutKey, sourceNodes };
  } catch {
    return null;
  }
}

function validateDirtyCandidates(
  scene: SceneSnapshot,
  base: DirtyDeltaBase,
): DirtyDeltaCandidates | null {
  const indexes = base.context.sourceNodeIndexById;
  if (indexes === undefined) return null;
  const nodes = new Map<string, SceneNode>();
  const values = new Map<string, JsonValue>();
  const hashes = new Map<string, string>();
  const actionIds = new Set<string>();
  const normalizedActionIds = new Set<string>(base.identity.normalized.ids.actionIds);
  for (const dirtyNodeId of base.dirtyNodeIds) {
    const index = indexes.get(dirtyNodeId);
    const current = index === undefined ? undefined : scene.nodes[index];
    const previous = index === undefined ? undefined : base.sourceNodes[index];
    if (
      current === undefined ||
      previous === undefined ||
      current.id !== dirtyNodeId ||
      !isDeeplyFrozen(current)
    ) {
      return null;
    }
    const validated = validateSceneNode(current);
    if (!validated.ok || sceneNodeId(validated.value) !== dirtyNodeId) return null;
    if (!sameNodeTopology(previous, current)) return null;
    if (!validCandidateReferences(current, previous, indexes, normalizedActionIds)) return null;
    for (const binding of current.bindings) {
      if (actionIds.has(binding.actionId)) return null;
      actionIds.add(binding.actionId);
    }
    nodes.set(dirtyNodeId, current);
    values.set(dirtyNodeId, validated.value);
    hashes.set(dirtyNodeId, sha256Text(serializeCanonicalJson(validated.value)));
  }
  return { hashes, nodes, values };
}

export function revisionIdentityKey(sessionGeneration: string, revision: string): string {
  return `${sessionGeneration}:${revision}`;
}

function patchNormalizedScene(
  source: NormalizedScene,
  scene: SceneSnapshot,
  sourceNodes: readonly SceneNode[],
  sourceNodeIndexById: ReadonlyMap<string, number>,
  candidateNodes: ReadonlyMap<string, SceneNode>,
  candidateValues: ReadonlyMap<string, JsonValue>,
): NormalizedScene | null {
  if (!isJsonObject(source.value)) return null;
  const sourceValueNodes = asJsonArray(source.value.nodes);
  if (sourceValueNodes === null || sourceValueNodes.length !== sourceNodes.length) return null;
  const nodes: JsonValue[] = [...sourceValueNodes];
  const replacedActionIds = new Set<string>();
  for (const [id, candidate] of candidateValues) {
    const index = sourceNodeIndexById.get(id);
    if (index === undefined) return null;
    nodes[index] = candidate;
    for (const binding of sourceNodes[index]?.bindings ?? [])
      replacedActionIds.add(binding.actionId);
  }
  const candidateActionIds = [...candidateNodes.values()].flatMap((node) =>
    node.bindings.map((binding) => binding.actionId),
  );
  const actionIds = source.ids.actionIds
    .filter((id) => !replacedActionIds.has(id))
    .concat(candidateActionIds)
    .toSorted((left, right) => {
      const leftValue = BigInt(left);
      const rightValue = BigInt(right);
      return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    });
  const value = Object.freeze({
    ...source.value,
    baseRevision: scene.baseRevision,
    revision: scene.revision,
    sessionGeneration: scene.sessionGeneration,
    nodes: Object.freeze(nodes),
  });
  const patchedCanonicalJson = canonicalJson(value);
  if (patchedCanonicalJson === null) return null;
  return Object.freeze({
    canonicalJson: patchedCanonicalJson,
    ids: Object.freeze({
      actionIds: Object.freeze(actionIds),
      nodeIds: source.ids.nodeIds,
      surfaceIds: source.ids.surfaceIds,
    }),
    semanticHash: "",
    value,
  });
}

function dirtySceneCacheKey(
  identity: SceneRenderIdentity,
  scene: SceneSnapshot,
  candidateHashes: ReadonlyMap<string, string>,
): string {
  const dirtyNodes = [...candidateHashes.entries()]
    .map(([id, hash]) => ({ hash, id }))
    .toSorted((left, right) => {
      const leftValue = BigInt(left.id);
      const rightValue = BigInt(right.id);
      return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    });
  return sha256Text(
    serializeCanonicalJson({
      baseSemanticHash: identity.normalized.semanticHash,
      baseRevision: scene.baseRevision,
      dirtyNodes,
      revision: scene.revision,
      sessionGeneration: scene.sessionGeneration,
    }),
  );
}

function validCandidateReferences(
  candidate: SceneNode,
  previous: SceneNode,
  sourceIndexes: ReadonlyMap<string, number>,
  normalizedActionIds: ReadonlySet<string>,
): boolean {
  for (const relationship of candidate.semantics?.relationships ?? []) {
    if (!sourceIndexes.has(relationship)) return false;
  }
  const previousActionIds = new Set<string>(previous.bindings.map((binding) => binding.actionId));
  const candidateActionIds = new Set<string>();
  for (const binding of candidate.bindings) {
    if (candidateActionIds.has(binding.actionId)) return false;
    if (normalizedActionIds.has(binding.actionId) && !previousActionIds.has(binding.actionId)) {
      return false;
    }
    candidateActionIds.add(binding.actionId);
  }
  return true;
}

function sameTopology(identity: SceneRenderIdentity, scene: SceneSnapshot): boolean {
  const roots = canonicalJson(scene.roots);
  const surfaces = canonicalJson(scene.surfaces);
  const sourceRoots = canonicalJson(identity.roots);
  const sourceSurfaces = canonicalJson(identity.surfaces);
  return (
    roots !== null && surfaces !== null && roots === sourceRoots && surfaces === sourceSurfaces
  );
}

function sameSpec(left: SceneSnapshot["spec"], right: SceneSnapshot["spec"]): boolean {
  return left.contractId === right.contractId && left.revision === right.revision;
}

function sameNodeTopology(left: SceneNode, right: SceneNode): boolean {
  return (
    left.kind === right.kind &&
    canonicalJson({
      anchorId: left.anchorId ?? null,
      children: left.children,
      portalTarget: left.portalTarget,
    }) ===
      canonicalJson({
        anchorId: right.anchorId ?? null,
        children: right.children,
        portalTarget: right.portalTarget,
      })
  );
}

function canonicalJson(value: unknown): string | null {
  const normalized = normalizeJsonValue(value);
  return normalized.ok ? serializeCanonicalJson(normalized.value) : null;
}

function asJsonArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? value : null;
}

function sceneNodeId(value: JsonValue): string | null {
  if (!isJsonObject(value)) return null;
  return typeof value.id === "string" ? value.id : null;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFrozenSceneWrapper(scene: SceneSnapshot): boolean {
  if (!Object.isFrozen(scene)) return false;
  const prototype: unknown = Object.getPrototypeOf(scene);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(scene);
  if (keys.length !== SCENE_SNAPSHOT_WRAPPER_KEYS.size) return false;
  for (const key of keys) {
    if (typeof key !== "string" || !SCENE_SNAPSHOT_WRAPPER_KEYS.has(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(scene, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      return false;
    }
  }
  return (
    Array.isArray(scene.nodes) &&
    Array.isArray(scene.roots) &&
    Array.isArray(scene.surfaces) &&
    Object.isFrozen(scene.nodes) &&
    Object.isFrozen(scene.roots) &&
    Object.isFrozen(scene.surfaces)
  );
}

function isDeeplyFrozen(value: object, active = new WeakSet<object>()): boolean {
  if (!Object.isFrozen(value)) return false;
  if (active.has(value)) return true;
  active.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.get !== undefined) {
      return false;
    }
    const child: unknown = descriptor.value;
    if (child !== null && typeof child === "object" && !isDeeplyFrozen(child, active)) {
      return false;
    }
  }
  return true;
}

function isSafeRevision(value: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/u.test(value) && BigInt(value) <= UINT64_MAX;
}
