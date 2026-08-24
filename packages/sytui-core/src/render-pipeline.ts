import {
  contractSuccess,
  type AccessibilitySnapshot,
  type CellFrame,
  type ContractResult,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import {
  composeCellFrame,
  type CellFrameCursorInput,
  type CellFrameLinkInput,
  type CellFrameSpanInput,
} from "./frame.ts";
import { type LayoutResult, type LayoutViewport } from "./layout.ts";
import { getUnicodeProfile, type UnicodeProfileId } from "./unicode.ts";
import {
  admittedSceneSnapshot,
  normalizeSceneCandidate,
  type NormalizedScene,
} from "./scene-admission.ts";
import {
  collectStyles,
  composeSceneSpans,
  deriveInputCursor,
  type InputCursorSelection,
} from "./render-composition.ts";
import { computeNodeLayers, solveSceneLayout } from "./render-layout.ts";
import type { VisualLayer } from "./interaction.ts";
import { buildAccessibility, buildHitOwners, mapNodeParents } from "./render-interaction.ts";
import { buildSceneRenderInteraction, type SceneRenderInteraction } from "./render-artifacts.ts";
import { attachBackgroundHitOwners } from "./render-pipeline-spans.ts";
import { renderFailure } from "./render-shared.ts";
import {
  classifyHyperlinkUri,
  MAX_HYPERLINK_ENTRIES,
  MAX_HYPERLINK_METADATA_BYTES,
} from "./link-policy.ts";
import { type CustomSurfaceSnapshot, type CustomSurfaceSnapshotMap } from "./custom-surface.ts";
import { bindCustomSurfaceDimensions, snapshotRenderOptions } from "./render-pipeline-options.ts";
import {
  createRenderMetrics,
  NOOP_RENDER_METRICS,
  type RenderMetricsRecorder,
} from "./render-pipeline-metrics.ts";
import {
  prepareCachedRender,
  releaseCachedIdentity,
  retainCachedRender,
  validateRenderCacheEntries,
  validateRenderCacheWeight,
  type SceneRenderCacheState,
} from "./render-pipeline-cache.ts";
import {
  resolveStyleEnvironment,
  resolveTheme,
  resolvedThemeProfileHash,
  type ResolvedStyleEnvironment,
} from "./style-theme.ts";
import type { ResolvedTheme, StyleEnvironment, StyleTheme } from "./style.ts";
import {
  findSceneIdentity,
  retainSceneIdentity,
  renderCacheKey,
  cacheIdentifier,
  sceneIdentityCacheKey,
  type RenderReuseCapture,
  type SceneRenderIdentity,
  type SceneRenderReusableContext,
  type SceneRenderReusePlan,
} from "./render-pipeline-reuse.ts";
import { attemptDirtySceneAdmission } from "./render-pipeline-delta.ts";

export interface SceneRenderOptions {
  readonly viewport: LayoutViewport;
  readonly profile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly frameId?: string | bigint;
  readonly sceneRevision?: string | bigint;
  /**
   * Optional immutable-scene delta hint. The cache accepts it only when the
   * scene names the exact committed base revision and lists every changed
   * node; otherwise it performs ordinary complete admission.
   */
  readonly dirtyNodeIds?: readonly (string | bigint)[];
  /** Revision that the dirty-node delta is based on; defaults to scene.baseRevision. */
  readonly dirtyBaseRevision?: string | bigint | null;
  readonly cursor?: CellFrameCursorInput | null;
  /** Optional logical caret/selection offsets; the frame renders the active endpoint as a caret. */
  readonly inputSelection?: InputCursorSelection | null;
  readonly focusedNodeId?: string | bigint | null;
  readonly styleEnvironment?: StyleEnvironment;
  /** Theme registry used to resolve semantic glyph identities in the scene. */
  readonly theme?: StyleTheme;
  /** Optional clock used to include render stage timings in the result. */
  readonly metrics?: SceneRenderMetricsOptions;
  /** App-local custom snapshots keyed by their validated scene node IDs. */
  readonly customSurfaces?: CustomSurfaceSnapshotMap;
}

export type SceneRenderStage = "admission" | "layout" | "unicode" | "composition" | "interaction";

export interface SceneRenderMetricsOptions {
  /** Diagnostic clock in milliseconds; defaults to the monotonic performance clock. */
  readonly now?: () => number;
}

export interface SceneRenderMetrics {
  readonly totalMs: number;
  readonly stages: Readonly<Record<SceneRenderStage, number>>;
}

/** A bounded diagnostic view of an app-local scene render cache. */
export interface SceneRenderCacheStats {
  readonly bypasses: number;
  readonly evictions: number;
  readonly hits: number;
  readonly misses: number;
}

/** Bounded diagnostic counters for accepted and rejected incremental hints. */
export interface SceneRenderDeltaStats {
  readonly accepted: number;
  readonly rejected: number;
}

/** Bounded counters for app-local incremental render-cache layout reuse. */
export interface SceneRenderReuseStats {
  readonly layoutHits: number;
  readonly layoutMisses: number;
}

export interface SceneRenderCacheOptions {
  /** Maximum number of immutable render results retained by the cache. */
  readonly maxEntries?: number;
  /** Approximate cell/byte weight bound for retained results. */
  readonly maxWeight?: number;
}

/** Bounded app-local cache; callers own its lifetime and invalidation. */
export interface SceneRenderCache {
  readonly maxEntries: number;
  readonly maxWeight: number;
  readonly size: number;
  readonly weight: number;
  readonly stats: SceneRenderCacheStats;
  readonly deltaStats: SceneRenderDeltaStats;
  readonly reuseStats: SceneRenderReuseStats;
  clear(): void;
  render(scene: SceneSnapshot, options: SceneRenderOptions): ContractResult<SceneRenderResult>;
}

const HYPERLINK_TEXT_ENCODER = new TextEncoder();

export interface SceneRenderResult extends SceneRenderInteraction {
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly layout: LayoutResult;
  readonly metrics?: SceneRenderMetrics;
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

export interface RenderOptionsSnapshot {
  readonly cursor: CellFrameCursorInput | null | undefined;
  readonly focusedNodeId: string | bigint | null;
  readonly frameId: string | bigint | undefined;
  readonly profile: UnicodeProfileId | undefined;
  readonly sceneRevision: string | bigint | undefined;
  readonly dirtyNodeIds: readonly string[] | undefined;
  readonly dirtyBaseRevision: string | null | undefined;
  readonly styleEnvironment: StyleEnvironment;
  readonly theme: StyleTheme | undefined;
  readonly themeProfileHash: string | undefined;
  readonly inputSelection: InputCursorSelection | null | undefined;
  readonly customSurfaces: ReadonlyMap<string, CustomSurfaceSnapshot> | undefined;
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
  try {
    const metrics = createRenderMetrics(options.metrics);
    const totalStarted = metrics.start();
    const admissionStarted = metrics.start();
    const admitted = normalizeSceneCandidate(scene);
    metrics.add("admission", metrics.elapsed(admissionStarted));
    if (!admitted.ok) return admitted;

    // Admission creates a frozen JSON snapshot. Never traverse the caller's
    // object again: proxies or concurrent mutation must not change a frame
    // after validation has established its limits and references.
    const admittedScene = admittedSceneSnapshot(admitted.value);
    const renderOptions = snapshotRenderOptions(options, admittedScene);
    return renderAdmittedScene(admitted.value, renderOptions, metrics, totalStarted);
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

/**
 * Create a bounded, opt-in render cache for hosts that repeatedly render the
 * same immutable scene state. Mutable or structurally changed callers are
 * re-admitted on every call, while frozen snapshots retain a bounded identity
 * and dirty-set context so revision-only updates skip scene collection work.
 * Metrics and custom-surface registrations bypass reuse because both are
 * intentionally per-call or app-local mutable inputs.
 */
export function createSceneRenderCache(options: SceneRenderCacheOptions = {}): SceneRenderCache {
  const state: SceneRenderCacheState = {
    counters: {
      bypasses: 0,
      evictions: 0,
      hits: 0,
      misses: 0,
      layoutHits: 0,
      layoutMisses: 0,
      deltaAccepted: 0,
      deltaRejected: 0,
    },
    entries: new Map<string, SceneRenderResult>(),
    entryIdentities: new Map<string, SceneRenderIdentity>(),
    entryLayouts: new Map<string, string | null>(),
    entryWeights: new Map<string, number>(),
    identities: new Map<readonly SceneNode[], SceneRenderIdentity>(),
    revisionIdentities: new Map<string, SceneRenderIdentity>(),
    layouts: new Map<string, LayoutResult>(),
    maxEntries: validateRenderCacheEntries(options.maxEntries),
    maxWeight: validateRenderCacheWeight(options.maxWeight),
    nextIdentityId: 1,
    reusableContexts: new Map<string, SceneRenderReusableContext>(),
    rootContexts: new WeakMap(),
    weight: 0,
  };

  const cache: SceneRenderCache = {
    clear: (): void => {
      state.entries.clear();
      state.entryIdentities.clear();
      state.entryLayouts.clear();
      state.entryWeights.clear();
      state.identities.clear();
      state.revisionIdentities.clear();
      state.layouts.clear();
      state.reusableContexts.clear();
      state.rootContexts = new WeakMap();
      state.weight = 0;
    },
    get maxEntries(): number {
      return state.maxEntries;
    },
    get maxWeight(): number {
      return state.maxWeight;
    },
    get size(): number {
      return state.entries.size;
    },
    get weight(): number {
      return state.weight;
    },
    get stats(): SceneRenderCacheStats {
      const { bypasses, evictions, hits, misses } = state.counters;
      return Object.freeze({ bypasses, evictions, hits, misses });
    },
    get reuseStats(): SceneRenderReuseStats {
      const { layoutHits, layoutMisses } = state.counters;
      return Object.freeze({ layoutHits, layoutMisses });
    },
    get deltaStats(): SceneRenderDeltaStats {
      const { deltaAccepted, deltaRejected } = state.counters;
      return Object.freeze({ accepted: deltaAccepted, rejected: deltaRejected });
    },
    render: (scene, renderOptions) => renderCachedScene(scene, renderOptions, state),
  };
  return Object.freeze(cache);
}

function renderCachedScene(
  scene: SceneSnapshot,
  renderOptions: SceneRenderOptions,
  state: SceneRenderCacheState,
): ContractResult<SceneRenderResult> {
  if (renderOptions.metrics !== undefined || renderOptions.customSurfaces !== undefined) {
    state.counters.bypasses += 1;
    return renderScene(scene, renderOptions);
  }
  let identityForCleanup: SceneRenderIdentity | null = null;
  try {
    const previousIdentity = findSceneIdentity(scene, state.identities);
    const dirtyAdmission = attemptDirtySceneAdmission(scene, renderOptions, state);
    if (dirtyAdmission.kind === "rejected") state.counters.deltaRejected += 1;
    if (dirtyAdmission.kind === "accepted") state.counters.deltaAccepted += 1;
    const admitted =
      dirtyAdmission.kind === "accepted"
        ? contractSuccess(dirtyAdmission.normalized)
        : admitCachedScene(scene, previousIdentity);
    if (!admitted.ok) {
      state.counters.misses += 1;
      return admitted;
    }
    const admittedScene = admittedSceneSnapshot(admitted.value);
    const identity =
      dirtyAdmission.kind === "accepted"
        ? retainSceneIdentity(
            scene,
            admitted.value,
            state.identities,
            state.maxEntries,
            state.nextIdentityId++,
          )
        : (previousIdentity ??
          retainSceneIdentity(
            scene,
            admitted.value,
            state.identities,
            state.maxEntries,
            state.nextIdentityId++,
          ));
    identityForCleanup = identity;
    const snapshot = snapshotRenderOptions(renderOptions, admittedScene);
    const key = renderCacheKey(
      dirtyAdmission.kind === "accepted"
        ? dirtyAdmission.sceneHash
        : identity === null
          ? admitted.value.semanticHash
          : sceneIdentityCacheKey(identity, admittedScene),
      snapshot,
    );
    if (key === null) {
      releaseCachedIdentity(identity, state);
      return renderUncachedScene(admitted.value, snapshot, admittedScene.revision, state);
    }
    const cached = state.entries.get(key);
    if (cached !== undefined) return hitCachedScene(key, cached, state);

    state.counters.misses += 1;
    const prepared = prepareCachedRender(
      scene,
      admittedScene,
      snapshot,
      identity,
      key,
      state,
      dirtyAdmission.kind === "accepted" ? dirtyAdmission.plan : undefined,
      dirtyAdmission.kind === "accepted" ? dirtyAdmission.layoutKey : undefined,
    );
    const rendered = renderAdmittedScene(
      admitted.value,
      snapshot,
      NOOP_RENDER_METRICS,
      0,
      prepared.retainedLayout,
      prepared.plan,
      prepared.capture,
      admittedScene.revision,
    );
    if (!rendered.ok) {
      releaseCachedIdentity(identity, state);
      return rendered;
    }
    retainCachedRender(scene, rendered.value, prepared, state);
    return rendered;
  } catch (cause: unknown) {
    releaseCachedIdentity(identityForCleanup, state);
    return renderFailure(cause);
  }
}

function admitCachedScene(
  scene: SceneSnapshot,
  previousIdentity: SceneRenderIdentity | null,
): ContractResult<NormalizedScene> {
  return previousIdentity === null
    ? normalizeSceneCandidate(scene)
    : contractSuccess(previousIdentity.normalized);
}

function renderUncachedScene(
  normalized: NormalizedScene,
  options: RenderOptionsSnapshot,
  sceneRevision: string,
  state: SceneRenderCacheState,
): ContractResult<SceneRenderResult> {
  state.counters.bypasses += 1;
  return renderAdmittedScene(
    normalized,
    options,
    NOOP_RENDER_METRICS,
    0,
    undefined,
    undefined,
    undefined,
    sceneRevision,
  );
}

function hitCachedScene(
  key: string,
  cached: SceneRenderResult,
  state: SceneRenderCacheState,
): ContractResult<SceneRenderResult> {
  state.entries.delete(key);
  state.entries.set(key, cached);
  state.counters.hits += 1;
  return contractSuccess(cached);
}

function renderAdmittedScene(
  normalized: NormalizedScene,
  renderOptions: RenderOptionsSnapshot,
  metrics: RenderMetricsRecorder,
  totalStarted: number,
  retainedLayout?: LayoutResult,
  reusePlan?: SceneRenderReusePlan,
  reuseCapture?: RenderReuseCapture,
  sceneRevisionOverride?: string,
): ContractResult<SceneRenderResult> {
  try {
    const admittedScene = admittedSceneSnapshot(normalized);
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
    const graph = resolveRenderNodeGraph(admittedScene, reusePlan);
    const layoutStarted = metrics.start();
    const layout =
      retainedLayout === undefined
        ? solveSceneLayout(
            admittedScene,
            graph.nodes,
            profile.id,
            renderOptions.viewport,
            graph.layers,
            styleEnvironment,
            theme,
          )
        : contractSuccess(retainedLayout);
    metrics.add("layout", metrics.elapsed(layoutStarted));
    if (!layout.ok) return layout;
    const sceneRevision = sceneRevisionOverride ?? admittedScene.revision;
    const boundCustomSurfaces = bindCustomSurfaceDimensions(
      renderOptions.customSurfaces,
      layout.value,
    );
    const artifacts = resolveRenderArtifacts(admittedScene, graph, layout.value, reusePlan);
    const frame = composeRenderOutput(
      layout.value,
      graph,
      artifacts,
      profile,
      renderOptions,
      boundCustomSurfaces,
      styleEnvironment,
      theme,
      sceneRevision,
      metrics,
    );
    if (!frame.ok) return frame;
    const interactionStarted = metrics.start();
    const interactionResult = resolveRenderInteraction(
      admittedScene,
      graph,
      artifacts,
      layout.value,
      reusePlan,
      renderOptions.focusedNodeId,
      frame.value.sceneRevision,
    );
    if (!interactionResult.ok) return interactionResult;
    metrics.add("interaction", metrics.elapsed(interactionStarted));
    const result = createRenderedSceneResult(
      frame.value,
      layout.value,
      graph,
      artifacts,
      styleEnvironment,
      theme,
      interactionResult.value,
      metrics.finish(totalStarted),
      reuseCapture,
    );
    return contractSuccess(result);
  } catch (cause: unknown) {
    return renderFailure(cause);
  }
}

export const renderSceneFrame = renderScene;
export const renderSceneSnapshot = renderScene;

interface RenderNodeGraph {
  readonly layers: ReadonlyMap<string, VisualLayer>;
  readonly nodes: ReadonlyMap<string, SceneNode>;
  readonly parents: ReadonlyMap<string, string>;
}

interface RenderArtifacts {
  readonly hitOwners: ReadonlyMap<string, string | null>;
  readonly sceneLinks: SceneLinkProjection;
}

interface RenderInteractionResult {
  readonly accessibility: AccessibilitySnapshot;
  readonly focusedNodeKey: string;
  readonly interactions: SceneRenderInteraction;
}

function resolveRenderNodeGraph(
  admittedScene: SceneSnapshot,
  reusePlan: SceneRenderReusePlan | undefined,
): RenderNodeGraph {
  const reusable = reusePlan?.context;
  const nodes = reusePlan?.nodes ?? reusable?.nodes ?? createSceneNodeMap(admittedScene);
  const parents =
    reusePlan?.reuseParents && reusable !== undefined
      ? reusable.parents
      : mapNodeParents(admittedScene);
  const layers =
    reusePlan?.reuseLayers && reusable !== undefined
      ? reusable.layers
      : computeNodeLayers(admittedScene, nodes);
  return { layers, nodes, parents };
}

function resolveRenderArtifacts(
  admittedScene: SceneSnapshot,
  graph: RenderNodeGraph,
  layout: LayoutResult,
  reusePlan: SceneRenderReusePlan | undefined,
): RenderArtifacts {
  const reusable = reusePlan?.context;
  const sceneLinks =
    reusePlan?.reuseLinks && reusable !== undefined
      ? reusable.links
      : collectSceneLinks(admittedScene.nodes);
  // Rebuild ownership over visible nodes so clipped ancestors cannot become dispatch targets.
  const hitOwners =
    reusePlan?.reuseHitOwners && reusable !== undefined
      ? reusable.hitOwners
      : buildVisibleHitOwners(graph.nodes, graph.parents, layout);
  return { hitOwners, sceneLinks };
}

function composeRenderOutput(
  layout: LayoutResult,
  graph: RenderNodeGraph,
  artifacts: RenderArtifacts,
  profile: ReturnType<typeof getUnicodeProfile>,
  renderOptions: RenderOptionsSnapshot,
  customSurfaces: ReadonlyMap<string, CustomSurfaceSnapshot> | undefined,
  styleEnvironment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  sceneRevision: string,
  metrics: RenderMetricsRecorder,
): ContractResult<CellFrame> {
  const compositionStarted = metrics.start();
  const composed = composeRenderFrame(
    layout,
    graph.nodes,
    profile.id,
    renderOptions.viewport,
    graph.layers,
    artifacts.hitOwners,
    styleEnvironment,
    theme,
    renderOptions.focusedNodeId,
    renderOptions.inputSelection,
    customSurfaces,
    artifacts.sceneLinks.ids,
    metrics,
  );
  metrics.add("unicode", composed.unicodeElapsed);
  const cursor = resolveCursor(renderOptions, graph.nodes, layout, profile.id, composed.spans);
  const frame = composeCellFrame({
    columns: renderOptions.viewport.columns,
    cursor,
    frameId: renderOptions.frameId ?? sceneRevision,
    links: artifacts.sceneLinks.links,
    rows: renderOptions.viewport.rows,
    sceneRevision: renderOptions.sceneRevision ?? sceneRevision,
    spans: composed.spans,
    styles: composed.styles.records,
    themeProfileHash:
      renderOptions.themeProfileHash ?? resolvedThemeProfileHash(theme, styleEnvironment),
    unicodeProfileHash: profile.hash,
  });
  if (!frame.ok) return frame;
  metrics.add(
    "composition",
    Math.max(0, metrics.elapsed(compositionStarted) - composed.unicodeElapsed),
  );
  return frame;
}

function resolveRenderInteraction(
  admittedScene: SceneSnapshot,
  graph: RenderNodeGraph,
  artifacts: RenderArtifacts,
  layout: LayoutResult,
  reusePlan: SceneRenderReusePlan | undefined,
  focusedNodeId: string | bigint | null,
  sceneRevision: string,
): ContractResult<RenderInteractionResult> {
  const reusable = reusePlan?.context;
  const interactions =
    reusePlan?.reuseInteraction && reusable !== undefined
      ? reusable.interaction
      : buildSceneRenderInteraction(
          admittedScene,
          layout,
          graph.nodes,
          graph.layers,
          artifacts.hitOwners,
        );
  const focusedNodeKey = cacheIdentifier(focusedNodeId) ?? "null";
  const accessibility =
    reusePlan?.reuseAccessibility && reusable?.focusedNodeKey === focusedNodeKey
      ? contractSuccess(rebaseAccessibilitySnapshot(reusable.accessibility, sceneRevision))
      : buildAccessibility(admittedScene, layout, graph.nodes, focusedNodeId, sceneRevision);
  if (!accessibility.ok) return accessibility;
  return contractSuccess(
    Object.freeze({ accessibility: accessibility.value, focusedNodeKey, interactions }),
  );
}

function createRenderedSceneResult(
  frame: CellFrame,
  layout: LayoutResult,
  graph: RenderNodeGraph,
  artifacts: RenderArtifacts,
  styleEnvironment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  interaction: RenderInteractionResult,
  renderMetrics: SceneRenderMetrics | undefined,
  reuseCapture: RenderReuseCapture | undefined,
): SceneRenderResult {
  const result = Object.freeze({
    accessibility: interaction.accessibility,
    bindings: interaction.interactions.bindings,
    commandTargets: interaction.interactions.commandTargets,
    frame,
    focusOrder: interaction.interactions.focusOrder,
    focusScopes: interaction.interactions.focusScopes,
    hitRegions: interaction.interactions.hitRegions,
    layout,
    ...(renderMetrics === undefined ? {} : { metrics: renderMetrics }),
    parents: interaction.interactions.parents,
    styleEnvironment,
    theme,
    targets: interaction.interactions.targets,
  });
  if (reuseCapture !== undefined) {
    reuseCapture.context = Object.freeze({
      accessibility: interaction.accessibility,
      focusedNodeKey: interaction.focusedNodeKey,
      hitOwners: artifacts.hitOwners,
      interaction: interaction.interactions,
      layers: graph.layers,
      layout,
      links: artifacts.sceneLinks,
      nodes: graph.nodes,
      parents: graph.parents,
      sceneRevision: frame.sceneRevision,
    });
  }
  return result;
}

function composeRenderFrame(
  layout: LayoutResult,
  nodes: ReadonlyMap<string, SceneNode>,
  profile: UnicodeProfileId,
  viewport: LayoutViewport,
  layers: ReadonlyMap<string, VisualLayer>,
  hitOwners: ReadonlyMap<string, string | null>,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  focusedNodeId: string | bigint | null,
  inputSelection: InputCursorSelection | null | undefined,
  customSurfaces: ReadonlyMap<string, CustomSurfaceSnapshot> | undefined,
  linkIds: ReadonlyMap<string, string>,
  metrics: RenderMetricsRecorder,
): Readonly<{
  readonly spans: readonly CellFrameSpanInput[];
  readonly styles: ReturnType<typeof collectStyles>;
  readonly unicodeElapsed: number;
}> {
  const styles = collectStyles(layout, nodes, environment, theme, customSurfaces);
  const unicodeStarted = metrics.start();
  const spans = attachSceneLinkIds(
    attachBackgroundHitOwners(
      composeSceneSpans(
        layout,
        nodes,
        profile,
        viewport,
        styles.ids,
        layers,
        hitOwners,
        environment,
        theme,
        focusedNodeId,
        inputSelection,
        customSurfaces,
      ),
      hitOwners,
    ),
    linkIds,
  );
  return Object.freeze({
    spans,
    styles,
    unicodeElapsed: metrics.elapsed(unicodeStarted),
  });
}

export interface SceneLinkProjection {
  readonly ids: ReadonlyMap<string, string>;
  readonly links: readonly CellFrameLinkInput[];
}

function collectSceneLinks(nodes: readonly SceneNode[]): SceneLinkProjection {
  const ids = new Map<string, string>();
  const links: CellFrameLinkInput[] = [];
  const idsByUri = new Map<string, string>();
  let metadataBytes = 0;

  for (const node of nodes) {
    const uri = node.semantics?.role === "link" ? node.semantics.value : null;
    if (uri === null || !classifyHyperlinkUri(uri).ok) continue;
    const existingId = idsByUri.get(uri);
    if (existingId !== undefined) {
      ids.set(node.id, existingId);
      continue;
    }
    if (links.length >= MAX_HYPERLINK_ENTRIES) continue;
    const uriBytes = HYPERLINK_TEXT_ENCODER.encode(uri).byteLength;
    if (uriBytes > MAX_HYPERLINK_METADATA_BYTES - metadataBytes) continue;
    const linkId = `link:${String(links.length)}`;
    idsByUri.set(uri, linkId);
    links.push(Object.freeze({ id: linkId, uri }));
    ids.set(node.id, linkId);
    metadataBytes += uriBytes;
  }

  return Object.freeze({ ids, links: Object.freeze(links) });
}

function attachSceneLinkIds(
  spans: readonly CellFrameSpanInput[],
  linkIds: ReadonlyMap<string, string>,
): readonly CellFrameSpanInput[] {
  let changed = false;
  const linked = spans.map((span) => {
    if (span.linkId !== null && span.linkId !== undefined) return span;
    if (span.sourceStart === null || span.sourceEnd === null) return span;
    const linkId = linkIds.get(span.semanticOwner);
    if (linkId === undefined) return span;
    changed = true;
    return Object.freeze({ ...span, linkId });
  });
  return changed ? Object.freeze(linked) : spans;
}

function createSceneNodeMap(scene: SceneSnapshot): ReadonlyMap<string, SceneNode> {
  return new Map<string, SceneNode>(scene.nodes.map((node) => [node.id, node] as const));
}

function rebaseAccessibilitySnapshot(
  snapshot: AccessibilitySnapshot,
  sceneRevision: string,
): AccessibilitySnapshot {
  if (snapshot.revision === sceneRevision) return snapshot;
  return Object.freeze({ ...snapshot, revision: sceneRevision });
}

function buildVisibleHitOwners(
  nodes: ReadonlyMap<string, SceneNode>,
  parents: ReadonlyMap<string, string>,
  layout: LayoutResult,
): ReadonlyMap<string, string | null> {
  const visibleIds = new Set<string>(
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

function resolveCursor(
  options: RenderOptionsSnapshot,
  nodes: ReadonlyMap<string, SceneNode>,
  layout: LayoutResult,
  profile: UnicodeProfileId,
  spans: readonly CellFrameSpanInput[],
): CellFrameCursorInput | null {
  if (options.cursor !== undefined) return options.cursor;
  if (options.focusedNodeId === null) return null;
  const node = nodes.get(String(options.focusedNodeId));
  if (node?.props.kind !== "input") return null;
  const placement = layout.placements.find((candidate) => candidate.id === node.id);
  if (placement === undefined) return null;
  return deriveInputCursor(
    node,
    placement,
    profile,
    options.inputSelection,
    layout.viewport,
    spans,
  );
}
