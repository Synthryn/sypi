import type { SceneNode, SceneSnapshot } from "@sytui/spec";

import type { LayoutResult } from "./layout.ts";
import {
  createIdentityReusePlan,
  createSceneRenderReusePlan,
  findRootContext,
  renderLayoutCacheKey,
  retainSourceContext,
  sceneIdentityLayoutKey,
  type RenderReuseCapture,
  type SceneRenderIdentity,
  type SceneRenderReusableContext,
  type SceneRenderReusePlan,
} from "./render-pipeline-reuse.ts";
import type { RenderOptionsSnapshot, SceneRenderResult } from "./render-pipeline.ts";

const DEFAULT_RENDER_CACHE_WEIGHT = 64 * 1_048_576;
const MAX_RENDER_CACHE_WEIGHT = 1_073_741_824;
const DEFAULT_RENDER_CACHE_ENTRIES = 64;
const MAX_RENDER_CACHE_ENTRIES = 1_024;

export interface SceneRenderCacheCounters {
  bypasses: number;
  evictions: number;
  hits: number;
  misses: number;
  layoutHits: number;
  layoutMisses: number;
  deltaAccepted: number;
  deltaRejected: number;
}

export interface SceneRenderCacheState {
  readonly counters: SceneRenderCacheCounters;
  readonly entries: Map<string, SceneRenderResult>;
  readonly entryIdentities: Map<string, SceneRenderIdentity>;
  readonly entryLayouts: Map<string, string | null>;
  readonly entryWeights: Map<string, number>;
  readonly identities: Map<readonly SceneNode[], SceneRenderIdentity>;
  readonly revisionIdentities: Map<string, SceneRenderIdentity>;
  readonly layouts: Map<string, LayoutResult>;
  readonly maxEntries: number;
  readonly maxWeight: number;
  nextIdentityId: number;
  readonly reusableContexts: Map<string, SceneRenderReusableContext>;
  rootContexts: WeakMap<object, SceneRenderReusableContext>;
  weight: number;
}

export interface PreparedCachedRender {
  readonly capture: RenderReuseCapture | undefined;
  readonly key: string;
  readonly layoutKey: string | null;
  readonly identity: SceneRenderIdentity | null;
  readonly plan: SceneRenderReusePlan | undefined;
  readonly retainedLayout: LayoutResult | undefined;
}

export function prepareCachedRender(
  scene: SceneSnapshot,
  admittedScene: SceneSnapshot,
  options: RenderOptionsSnapshot,
  identity: SceneRenderIdentity | null,
  key: string,
  state: SceneRenderCacheState,
  reusePlanOverride?: SceneRenderReusePlan,
  layoutKeyOverride?: string | null,
): PreparedCachedRender {
  const layoutKey =
    layoutKeyOverride !== undefined
      ? layoutKeyOverride
      : identity === null
        ? renderLayoutCacheKey(admittedScene, options)
        : sceneIdentityLayoutKey(identity, options);
  const retainedContext = layoutKey === null ? undefined : state.reusableContexts.get(layoutKey);
  const candidateContext = findRootContext(scene, state.rootContexts);
  const candidatePlan =
    reusePlanOverride === undefined &&
    retainedContext === undefined &&
    candidateContext !== undefined
      ? createSceneRenderReusePlan(candidateContext, scene, admittedScene)
      : undefined;
  const plan =
    reusePlanOverride ??
    candidatePlan ??
    (retainedContext === undefined ? undefined : createIdentityReusePlan(retainedContext));
  const retainedLayout =
    plan !== undefined && plan.reuseLayout
      ? plan.context.layout
      : (retainedContext?.layout ??
        (layoutKey === null ? undefined : state.layouts.get(layoutKey)));
  const capture: RenderReuseCapture | undefined =
    identity === null || layoutKey === null ? undefined : { context: undefined };
  return { capture, identity, key, layoutKey, plan, retainedLayout };
}

export function retainCachedRender(
  scene: SceneSnapshot,
  rendered: SceneRenderResult,
  prepared: PreparedCachedRender,
  state: SceneRenderCacheState,
): void {
  if (prepared.retainedLayout === undefined) state.counters.layoutMisses += 1;
  else state.counters.layoutHits += 1;
  const weight =
    renderCacheWeight(rendered) +
    identityRetentionWeight(prepared.identity) +
    reusableContextRetentionWeight(prepared.capture?.context);
  if (weight > state.maxWeight) {
    releaseUnreferencedIdentity(prepared.identity, state);
    return;
  }
  while (state.entries.size >= state.maxEntries || state.weight + weight > state.maxWeight) {
    if (!evictOldestCachedEntry(state)) break;
  }
  const previousWeight = state.entryWeights.get(prepared.key);
  if (previousWeight !== undefined) state.weight -= previousWeight;
  const previousIdentity = state.entryIdentities.get(prepared.key);
  if (previousIdentity !== undefined && previousIdentity !== prepared.identity) {
    state.entryIdentities.delete(prepared.key);
    releaseUnreferencedIdentity(previousIdentity, state);
  }
  state.entries.set(prepared.key, rendered);
  if (prepared.identity !== null) state.entryIdentities.set(prepared.key, prepared.identity);
  state.entryWeights.set(prepared.key, weight);
  state.entryLayouts.set(prepared.key, prepared.layoutKey);
  state.weight += weight;
  if (prepared.layoutKey !== null) retainLayout(prepared.layoutKey, rendered.layout, state);
  if (prepared.layoutKey !== null && prepared.capture?.context !== undefined) {
    const context = retainSourceContext(scene, prepared.capture.context);
    retainReusableContextForCache(prepared.layoutKey, context, state);
    if (context.sourceRoot !== undefined) state.rootContexts.set(context.sourceRoot, context);
  }
  if (prepared.identity !== null) retainRevisionIdentity(prepared.identity, state);
}

/** Drop an identity created for a render that was not admitted into the cache. */
export function releaseCachedIdentity(
  identity: SceneRenderIdentity | null,
  state: SceneRenderCacheState,
): void {
  releaseUnreferencedIdentity(identity, state);
}

function retainRevisionIdentity(identity: SceneRenderIdentity, state: SceneRenderCacheState): void {
  const key = `${identity.sessionGeneration}:${identity.sourceRevision}`;
  if (state.revisionIdentities.size >= state.maxEntries && !state.revisionIdentities.has(key)) {
    const oldest = state.revisionIdentities.keys().next().value;
    if (oldest !== undefined) state.revisionIdentities.delete(oldest);
  }
  state.revisionIdentities.delete(key);
  state.revisionIdentities.set(key, identity);
}

export function validateRenderCacheWeight(value: number | undefined): number {
  const maxWeight = value ?? DEFAULT_RENDER_CACHE_WEIGHT;
  if (!Number.isSafeInteger(maxWeight) || maxWeight < 1 || maxWeight > MAX_RENDER_CACHE_WEIGHT) {
    throw new RangeError(
      `render cache maxWeight must be an integer from 1 to ${MAX_RENDER_CACHE_WEIGHT}`,
    );
  }
  return maxWeight;
}

export function validateRenderCacheEntries(value: number | undefined): number {
  const maxEntries = value ?? DEFAULT_RENDER_CACHE_ENTRIES;
  if (
    !Number.isSafeInteger(maxEntries) ||
    maxEntries < 1 ||
    maxEntries > MAX_RENDER_CACHE_ENTRIES
  ) {
    throw new RangeError(
      `render cache maxEntries must be an integer from 1 to ${MAX_RENDER_CACHE_ENTRIES}`,
    );
  }
  return maxEntries;
}

function renderCacheWeight(result: SceneRenderResult): number {
  const frameWeight = result.frame.columns * result.frame.rows * 16;
  const cellWeight = result.frame.cells.length * 8;
  const spanWeight = result.frame.spans.length * 256;
  const styleWeight = result.frame.styles.length * 128;
  const linkWeight = result.frame.links.length * 256;
  const layoutWeight = result.layout.placements.length * 512;
  const accessibilityWeight = result.accessibility.nodes.length * 256;
  const interactionWeight =
    (result.bindings.length +
      result.commandTargets.length +
      result.focusOrder.length +
      result.focusScopes.length +
      result.hitRegions.length +
      result.parents.length +
      result.targets.length) *
    128;
  return Math.max(
    1,
    frameWeight +
      cellWeight +
      spanWeight +
      styleWeight +
      linkWeight +
      layoutWeight +
      accessibilityWeight +
      interactionWeight,
  );
}

function identityRetentionWeight(identity: SceneRenderIdentity | null): number {
  if (identity === null) return 0;
  const normalized = identity.normalized;
  return (
    normalized.canonicalJson.length +
    normalized.ids.surfaceIds.length * 32 +
    normalized.ids.nodeIds.length * 32 +
    normalized.ids.actionIds.length * 32
  );
}

function reusableContextRetentionWeight(context: SceneRenderReusableContext | undefined): number {
  if (context === undefined) return 0;
  const mapEntries =
    context.hitOwners.size +
    context.layers.size +
    context.nodes.size +
    context.parents.size +
    (context.sourceNodeIndexById?.size ?? 0);
  const arrayEntries =
    context.accessibility.nodes.length +
    context.accessibility.textualProjection.length +
    context.interaction.bindings.length +
    context.interaction.commandTargets.length +
    context.interaction.focusOrder.length +
    context.interaction.focusScopes.length +
    context.interaction.hitRegions.length +
    context.interaction.parents.length +
    context.interaction.targets.length +
    context.layout.placements.length +
    context.links.links.length;
  const sourceUnits = context.sourceNodes?.length ?? 0;
  return mapEntries * 8 + arrayEntries * 32 + sourceUnits * 64;
}

function evictOldestCachedEntry(state: SceneRenderCacheState): boolean {
  const oldest = state.entries.keys().next().value;
  if (oldest === undefined) return false;
  releaseCachedEntry(oldest, state);
  state.counters.evictions += 1;
  return true;
}

function releaseCachedEntry(key: string, state: SceneRenderCacheState): void {
  state.entries.delete(key);
  const weight = state.entryWeights.get(key);
  if (weight !== undefined) state.weight = Math.max(0, state.weight - weight);
  state.entryWeights.delete(key);
  const identity = state.entryIdentities.get(key);
  state.entryIdentities.delete(key);
  if (identity !== undefined) releaseUnreferencedIdentity(identity, state);
  const layoutKey = state.entryLayouts.get(key);
  state.entryLayouts.delete(key);
  if (
    layoutKey === undefined ||
    layoutKey === null ||
    [...state.entryLayouts.values()].includes(layoutKey)
  ) {
    return;
  }
  const context = state.reusableContexts.get(layoutKey);
  state.layouts.delete(layoutKey);
  state.reusableContexts.delete(layoutKey);
  if (context?.sourceRoot !== undefined && state.rootContexts.get(context.sourceRoot) === context) {
    state.rootContexts.delete(context.sourceRoot);
  }
}

function releaseUnreferencedIdentity(
  identity: SceneRenderIdentity | null,
  state: SceneRenderCacheState,
): void {
  if (identity === null) return;
  for (const retained of state.entryIdentities.values()) {
    if (retained === identity) return;
  }
  for (const [nodes, retained] of state.identities) {
    if (retained === identity) state.identities.delete(nodes);
  }
  const revisionKey = `${identity.sessionGeneration}:${identity.sourceRevision}`;
  if (state.revisionIdentities.get(revisionKey) === identity) {
    state.revisionIdentities.delete(revisionKey);
  }
}

function retainReusableContextForCache(
  key: string,
  context: SceneRenderReusableContext,
  state: SceneRenderCacheState,
): void {
  const previous = state.reusableContexts.get(key);
  if (
    previous?.sourceRoot !== undefined &&
    previous.sourceRoot !== context.sourceRoot &&
    state.rootContexts.get(previous.sourceRoot) === previous
  ) {
    state.rootContexts.delete(previous.sourceRoot);
  }
  if (state.reusableContexts.size >= state.maxEntries && previous === undefined) {
    const oldestKey = state.reusableContexts.keys().next().value;
    if (oldestKey !== undefined) {
      const oldest = state.reusableContexts.get(oldestKey);
      state.reusableContexts.delete(oldestKey);
      if (
        oldest?.sourceRoot !== undefined &&
        state.rootContexts.get(oldest.sourceRoot) === oldest
      ) {
        state.rootContexts.delete(oldest.sourceRoot);
      }
    }
  }
  state.reusableContexts.delete(key);
  state.reusableContexts.set(key, context);
}

function retainLayout(key: string, layout: LayoutResult, state: SceneRenderCacheState): void {
  if (state.layouts.size >= state.maxEntries && !state.layouts.has(key)) {
    const oldest = state.layouts.keys().next().value;
    if (oldest !== undefined) state.layouts.delete(oldest);
  }
  state.layouts.delete(key);
  state.layouts.set(key, layout);
}
