import type { SceneNode, SceneSnapshot } from "@sytui/spec";

import type { LayoutResult } from "./layout.ts";
import {
  createIdentityReusePlan,
  createSceneRenderReusePlan,
  findRootContext,
  renderLayoutCacheKey,
  retainReusableContext,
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
  const weight = renderCacheWeight(rendered);
  if (weight > state.maxWeight) return;
  while (state.entries.size >= state.maxEntries || state.weight + weight > state.maxWeight) {
    if (!evictOldestCachedEntry(state)) break;
  }
  const previousWeight = state.entryWeights.get(prepared.key);
  if (previousWeight !== undefined) state.weight -= previousWeight;
  state.entries.set(prepared.key, rendered);
  state.entryWeights.set(prepared.key, weight);
  state.entryLayouts.set(prepared.key, prepared.layoutKey);
  state.weight += weight;
  if (prepared.layoutKey !== null) retainLayout(prepared.layoutKey, rendered.layout, state);
  if (prepared.layoutKey !== null && prepared.capture?.context !== undefined) {
    const context = retainSourceContext(scene, prepared.capture.context);
    retainReusableContext(prepared.layoutKey, context, state.reusableContexts, state.maxEntries);
    if (context.sourceRoot !== undefined) state.rootContexts.set(context.sourceRoot, context);
  }
  if (prepared.identity !== null) retainRevisionIdentity(prepared.identity, state);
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
  if (context?.sourceRoot !== undefined) state.rootContexts.delete(context.sourceRoot);
}

function retainLayout(key: string, layout: LayoutResult, state: SceneRenderCacheState): void {
  if (state.layouts.size >= state.maxEntries && !state.layouts.has(key)) {
    const oldest = state.layouts.keys().next().value;
    if (oldest !== undefined) state.layouts.delete(oldest);
  }
  state.layouts.delete(key);
  state.layouts.set(key, layout);
}
