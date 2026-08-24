import {
  contractSuccess,
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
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
import {
  admitCustomSurfaceSnapshot,
  bindCustomSurfaceSnapshotDimensions,
  type CustomSurfaceSnapshot,
  type CustomSurfaceSnapshotMap,
} from "./custom-surface.ts";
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

/** Bounded counters for app-local incremental render-cache layout reuse. */
export interface SceneRenderReuseStats {
  readonly layoutHits: number;
  readonly layoutMisses: number;
}

export interface SceneRenderCacheOptions {
  /** Maximum number of immutable render results retained by the cache. */
  readonly maxEntries?: number;
}

/** Bounded app-local cache; callers own its lifetime and invalidation. */
export interface SceneRenderCache {
  readonly maxEntries: number;
  readonly size: number;
  readonly stats: SceneRenderCacheStats;
  readonly reuseStats: SceneRenderReuseStats;
  clear(): void;
  render(scene: SceneSnapshot, options: SceneRenderOptions): ContractResult<SceneRenderResult>;
}

const DEFAULT_RENDER_CACHE_ENTRIES = 64;
const MAX_RENDER_CACHE_ENTRIES = 1_024;
const HYPERLINK_TEXT_ENCODER = new TextEncoder();

export interface SceneRenderResult extends SceneRenderInteraction {
  readonly accessibility: AccessibilitySnapshot;
  readonly frame: CellFrame;
  readonly layout: LayoutResult;
  readonly metrics?: SceneRenderMetrics;
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

interface RenderOptionsSnapshot {
  readonly cursor: CellFrameCursorInput | null | undefined;
  readonly focusedNodeId: string | bigint | null;
  readonly frameId: string | bigint | undefined;
  readonly profile: UnicodeProfileId | undefined;
  readonly sceneRevision: string | bigint | undefined;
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
 * same immutable scene state. Admission and the cache key are recomputed for
 * mutable or structurally changed callers, so mutating or replacing a
 * caller-owned scene cannot return a stale frame. Metrics and custom-surface
 * registrations bypass reuse because both are intentionally per-call or
 * app-local mutable inputs.
 */
export function createSceneRenderCache(options: SceneRenderCacheOptions = {}): SceneRenderCache {
  const maxEntries = validateRenderCacheEntries(options.maxEntries);
  const entries = new Map<string, SceneRenderResult>();
  let bypasses = 0;
  let evictions = 0;
  let hits = 0;
  let misses = 0;
  let layoutHits = 0;
  let layoutMisses = 0;
  const layouts = new Map<string, LayoutResult>();

  const cache: SceneRenderCache = {
    clear: (): void => {
      entries.clear();
      layouts.clear();
    },
    get maxEntries(): number {
      return maxEntries;
    },
    get size(): number {
      return entries.size;
    },
    get stats(): SceneRenderCacheStats {
      return Object.freeze({ bypasses, evictions, hits, misses });
    },
    get reuseStats(): SceneRenderReuseStats {
      return Object.freeze({ layoutHits, layoutMisses });
    },
    render: (scene, renderOptions): ContractResult<SceneRenderResult> => {
      if (renderOptions.metrics !== undefined || renderOptions.customSurfaces !== undefined) {
        bypasses += 1;
        return renderScene(scene, renderOptions);
      }

      try {
        const admitted = normalizeSceneCandidate(scene);
        if (!admitted.ok) {
          misses += 1;
          return admitted;
        }
        const admittedScene = admittedSceneSnapshot(admitted.value);
        const snapshot = snapshotRenderOptions(renderOptions, admittedScene);
        const key = renderCacheKey(admitted.value.semanticHash, snapshot);
        if (key === null) {
          bypasses += 1;
          return renderAdmittedScene(admitted.value, snapshot, NOOP_RENDER_METRICS, 0);
        }
        const cached = entries.get(key);
        if (cached !== undefined) {
          entries.delete(key);
          entries.set(key, cached);
          hits += 1;
          return contractSuccess(cached);
        }

        misses += 1;
        const layoutKey = renderLayoutCacheKey(admittedScene, snapshot);
        const retainedLayout = layoutKey === null ? undefined : layouts.get(layoutKey);
        const rendered = renderAdmittedScene(
          admitted.value,
          snapshot,
          NOOP_RENDER_METRICS,
          0,
          retainedLayout,
        );
        if (!rendered.ok) return rendered;
        if (retainedLayout === undefined) layoutMisses += 1;
        else layoutHits += 1;
        if (entries.size >= maxEntries) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) {
            entries.delete(oldest);
            evictions += 1;
          }
        }
        entries.set(key, rendered.value);
        if (layoutKey !== null) {
          if (layouts.size >= maxEntries && !layouts.has(layoutKey)) {
            const oldest = layouts.keys().next().value;
            if (oldest !== undefined) layouts.delete(oldest);
          }
          layouts.delete(layoutKey);
          layouts.set(layoutKey, rendered.value.layout);
        }
        return rendered;
      } catch (cause: unknown) {
        return renderFailure(cause);
      }
    },
  };
  return Object.freeze(cache);
}

function validateRenderCacheEntries(value: number | undefined): number {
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

function renderCacheKey(sceneHash: string, options: RenderOptionsSnapshot): string | null {
  const candidate = {
    cursor:
      options.cursor === undefined
        ? { kind: "auto" }
        : options.cursor === null
          ? { kind: "none" }
          : { kind: "explicit", value: options.cursor },
    focusedNodeId: cacheIdentifier(options.focusedNodeId),
    frameId: cacheIdentifier(options.frameId),
    inputSelection:
      options.inputSelection === undefined
        ? { kind: "auto" }
        : options.inputSelection === null
          ? { kind: "none" }
          : { kind: "explicit", value: cacheInputSelection(options.inputSelection) },
    profile: options.profile ?? null,
    sceneHash,
    sceneRevision: cacheIdentifier(options.sceneRevision),
    styleEnvironment: {
      ascii: options.styleEnvironment.ascii ?? null,
      colorDepth: options.styleEnvironment.colorDepth ?? null,
      colorScheme: options.styleEnvironment.colorScheme ?? null,
      mouse: options.styleEnvironment.mouse ?? null,
      noColor: options.styleEnvironment.noColor ?? null,
      reducedMotion: options.styleEnvironment.reducedMotion ?? null,
    },
    theme: options.theme ?? null,
    themeProfileHash: options.themeProfileHash ?? null,
    viewport: options.viewport,
  };
  const normalized = normalizeJsonValue(candidate);
  if (!normalized.ok) return null;
  return sha256Text(serializeCanonicalJson(normalized.value));
}

/** Build a geometry-only key while retaining every placement-affecting input. */
function renderLayoutCacheKey(scene: SceneSnapshot, options: RenderOptionsSnapshot): string | null {
  const normalized = normalizeJsonValue({
    nodes: scene.nodes.map(layoutNodeProjection),
    profile: options.profile ?? null,
    roots: scene.roots,
    sessionGeneration: scene.sessionGeneration,
    styleEnvironment: {
      ascii: options.styleEnvironment?.ascii ?? null,
      colorDepth: options.styleEnvironment?.colorDepth ?? null,
      colorScheme: options.styleEnvironment?.colorScheme ?? null,
      mouse: options.styleEnvironment?.mouse ?? null,
      noColor: options.styleEnvironment?.noColor ?? null,
      reducedMotion: options.styleEnvironment?.reducedMotion ?? null,
    },
    surfaces: scene.surfaces,
    theme: options.theme ?? null,
    viewport: options.viewport,
  });
  if (!normalized.ok) return null;
  return sha256Text(serializeCanonicalJson(normalized.value));
}

function layoutNodeProjection(node: SceneNode): Readonly<Record<string, unknown>> {
  const props = node.props;
  const omitFixedContent =
    (props.kind === "text" || props.kind === "input") &&
    node.style.layout.width.kind !== "auto" &&
    node.style.layout.height.kind !== "auto";
  const geometryProps = omitFixedContent ? fixedContentProps(props) : props;
  return {
    anchorId: node.anchorId ?? null,
    children: node.children,
    id: node.id,
    kind: node.kind,
    portalTarget: node.portalTarget,
    props: geometryProps,
    style: node.style.layout,
  };
}

function fixedContentProps(props: SceneNode["props"]): Readonly<Record<string, unknown>> {
  if (props.kind === "text") {
    return Object.freeze({
      kind: props.kind,
      selectable: props.selectable,
      ...(props.glyph === undefined ? {} : { glyph: props.glyph }),
    });
  }
  if (props.kind !== "input") throw new Error("fixed content projection received non-text props");
  return Object.freeze({
    kind: props.kind,
    multiline: props.multiline,
    placeholder: props.placeholder,
  });
}

function cacheIdentifier(value: string | bigint | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return `${typeof value}:${value.toString()}`;
}

function cacheInputSelection(selection: InputCursorSelection): Readonly<{
  readonly cursor: number | null;
  readonly selectionEnd: number | null;
  readonly selectionStart: number | null;
  readonly viewport: Readonly<{ readonly leftColumn: number; readonly topLine: number }> | null;
}> {
  return {
    cursor: selection.cursor ?? null,
    selectionEnd: selection.selectionEnd ?? null,
    selectionStart: selection.selectionStart ?? null,
    viewport:
      selection.viewport === undefined
        ? null
        : {
            leftColumn: selection.viewport.leftColumn,
            topLine: selection.viewport.topLine,
          },
  };
}

function renderAdmittedScene(
  normalized: NormalizedScene,
  renderOptions: RenderOptionsSnapshot,
  metrics: RenderMetricsRecorder,
  totalStarted: number,
  retainedLayout?: LayoutResult,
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
    const nodes = new Map<string, SceneNode>(
      admittedScene.nodes.map((node) => [node.id, node] as const),
    );
    const parents = mapNodeParents(admittedScene);
    const layers = computeNodeLayers(admittedScene, nodes);
    const layoutStarted = metrics.start();
    const layout =
      retainedLayout === undefined
        ? solveSceneLayout(
            admittedScene,
            nodes,
            profile.id,
            renderOptions.viewport,
            layers,
            styleEnvironment,
            theme,
          )
        : contractSuccess(retainedLayout);
    metrics.add("layout", metrics.elapsed(layoutStarted));
    if (!layout.ok) return layout;
    const boundCustomSurfaces = bindCustomSurfaceDimensions(
      renderOptions.customSurfaces,
      layout.value,
    );
    const sceneLinks = collectSceneLinks(admittedScene.nodes);
    // Rebuild ownership over visible nodes so clipped ancestors cannot become dispatch targets.
    const hitOwners = buildVisibleHitOwners(nodes, parents, layout.value);
    const compositionStarted = metrics.start();
    const composed = composeRenderFrame(
      layout.value,
      nodes,
      profile.id,
      renderOptions.viewport,
      layers,
      hitOwners,
      styleEnvironment,
      theme,
      renderOptions.focusedNodeId,
      renderOptions.inputSelection,
      boundCustomSurfaces,
      sceneLinks.ids,
      metrics,
    );
    metrics.add("unicode", composed.unicodeElapsed);
    const cursor = resolveCursor(renderOptions, nodes, layout.value, profile.id, composed.spans);
    const frame = composeCellFrame({
      columns: renderOptions.viewport.columns,
      cursor,
      frameId: renderOptions.frameId ?? admittedScene.revision,
      links: sceneLinks.links,
      rows: renderOptions.viewport.rows,
      sceneRevision: renderOptions.sceneRevision ?? admittedScene.revision,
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
    const interactionStarted = metrics.start();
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
    metrics.add("interaction", metrics.elapsed(interactionStarted));
    const renderMetrics = metrics.finish(totalStarted);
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
        ...(renderMetrics === undefined ? {} : { metrics: renderMetrics }),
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

interface SceneLinkProjection {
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

interface RenderMetricsRecorder {
  readonly add: (stage: SceneRenderStage, elapsedMs: number) => void;
  readonly elapsed: (startedAt: number) => number;
  readonly finish: (startedAt: number) => SceneRenderMetrics | undefined;
  readonly start: () => number;
}

function createRenderMetrics(
  options: SceneRenderMetricsOptions | undefined,
): RenderMetricsRecorder {
  if (options === undefined) return NOOP_RENDER_METRICS;
  const now = options.now ?? monotonicNow;
  let lastNow: number | undefined;
  const readNow = (): number => {
    const reading = now();
    if (!Number.isFinite(reading)) {
      throw new Error("render metrics clock returned a non-finite value");
    }
    if (lastNow !== undefined && reading < lastNow) return lastNow;
    lastNow = reading;
    return reading;
  };
  const stages: Record<SceneRenderStage, number> = {
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
  return {
    add: (stage, elapsedMs): void => {
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
        throw new Error("render metrics produced an invalid stage duration");
      }
      stages[stage] = Math.min(Number.MAX_VALUE, stages[stage] + elapsedMs);
    },
    elapsed: (startedAt): number => {
      const elapsed = readNow() - startedAt;
      if (!Number.isFinite(elapsed)) return Number.MAX_VALUE;
      return Math.max(0, elapsed);
    },
    finish: (startedAt): SceneRenderMetrics => {
      const elapsed = readNow() - startedAt;
      const totalMs = Number.isFinite(elapsed) ? Math.max(0, elapsed) : Number.MAX_VALUE;
      return Object.freeze({
        stages: Object.freeze({ ...stages }),
        totalMs,
      });
    },
    start: (): number => readNow(),
  };
}

function monotonicNow(): number {
  return performance.now();
}

const NOOP_RENDER_METRICS: RenderMetricsRecorder = Object.freeze({
  add: (): void => {},
  elapsed: (): number => 0,
  finish: (): undefined => undefined,
  start: (): number => 0,
});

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

function snapshotRenderOptions(
  options: SceneRenderOptions,
  scene: SceneSnapshot,
): RenderOptionsSnapshot {
  const viewport = options.viewport;
  const cursor = options.cursor;
  return Object.freeze({
    cursor:
      cursor === undefined
        ? undefined
        : cursor === null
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
    inputSelection:
      options.inputSelection === undefined
        ? undefined
        : options.inputSelection === null
          ? null
          : Object.freeze({
              cursor: options.inputSelection.cursor,
              selectionEnd: options.inputSelection.selectionEnd,
              selectionStart: options.inputSelection.selectionStart,
              viewport:
                options.inputSelection.viewport === undefined
                  ? undefined
                  : Object.freeze({
                      leftColumn: options.inputSelection.viewport.leftColumn,
                      topLine: options.inputSelection.viewport.topLine,
                    }),
            }),
    customSurfaces: snapshotCustomSurfaces(options.customSurfaces, scene),
    viewport: Object.freeze({ columns: viewport.columns, rows: viewport.rows }),
  });
}

function snapshotCustomSurfaces(
  input: CustomSurfaceSnapshotMap | undefined,
  scene: SceneSnapshot,
): ReadonlyMap<string, CustomSurfaceSnapshot> | undefined {
  if (input === undefined) return undefined;
  const nodes = new Map<string, SceneNode>(scene.nodes.map((node) => [node.id, node] as const));
  const entries = isSnapshotMap(input)
    ? [...input.entries()]
    : Object.keys(snapshotRecord(input)).map(
        (nodeId) => [nodeId, snapshotRecord(input)[nodeId]] as const,
      );
  const snapshots = new Map<string, CustomSurfaceSnapshot>();
  for (const [nodeId, snapshot] of entries) {
    const node = nodes.get(nodeId);
    if (node === undefined || node.props.kind !== "custom-surface") {
      throw new Error(`custom surface snapshot key ${nodeId} is not a custom-surface scene node`);
    }
    snapshots.set(
      nodeId,
      admitCustomSurfaceSnapshot(snapshot, {
        alt: node.props.alt,
        protocol: node.props.protocol,
      }),
    );
  }
  return snapshots;
}

function bindCustomSurfaceDimensions(
  input: ReadonlyMap<string, CustomSurfaceSnapshot> | undefined,
  layout: LayoutResult,
): ReadonlyMap<string, CustomSurfaceSnapshot> | undefined {
  if (input === undefined) return undefined;
  const placements = new Map<string, LayoutResult["placements"][number]>(
    layout.placements.map((placement) => [placement.id, placement] as const),
  );
  const bound = new Map<string, CustomSurfaceSnapshot>();
  for (const [nodeId, snapshot] of input) {
    const placement = placements.get(nodeId);
    bound.set(
      nodeId,
      placement === undefined
        ? snapshot
        : bindCustomSurfaceSnapshotDimensions(
            snapshot,
            placement.rect.width,
            placement.rect.height,
          ),
    );
  }
  return bound;
}

function snapshotRecord(
  input: CustomSurfaceSnapshotMap,
): Readonly<Record<string, CustomSurfaceSnapshot>> {
  if (!isSnapshotRecord(input)) {
    throw new Error("custom surface snapshots must be a map or record");
  }
  return input;
}

function isSnapshotMap(
  input: CustomSurfaceSnapshotMap,
): input is ReadonlyMap<string, CustomSurfaceSnapshot> {
  return input instanceof Map;
}

function isSnapshotRecord(
  input: CustomSurfaceSnapshotMap,
): input is Readonly<Record<string, CustomSurfaceSnapshot>> {
  return !(input instanceof Map);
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
