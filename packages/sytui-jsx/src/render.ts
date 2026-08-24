import {
  createSceneRenderCache,
  renderScene as renderCoreScene,
  type SceneRenderCache,
  type InputCursorSelection,
  type SceneRenderInteraction,
  type SceneRenderResult,
  type StyleEnvironment,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  contractSuccess,
  type CellFrame,
  type ContractResult,
  type SceneSnapshot,
} from "@sytui/spec";

import type { UIElement } from "./index.ts";
import {
  projectElementWithMetadata,
  type ProjectedElement,
  type SceneProjectionOptions,
} from "./scene.ts";

const DEFAULT_ELEMENT_RENDER_CACHES = new WeakMap<UIElement, SceneRenderCache>();
const projectionCache = new WeakMap<UIElement, ProjectionCacheEntry>();
const immutableElements = new WeakSet<object>();
const mutableElements = new WeakSet<object>();
const immutableStyleStates = new WeakSet<object>();
const mutableStyleStates = new WeakSet<object>();
const styleStateTokens = new WeakMap<object, number>();
let nextStyleStateToken = 1;

export interface SceneRenderOptions extends SceneProjectionOptions {
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  /** Theme registry used to resolve semantic glyph roles and style tokens. */
  readonly theme?: StyleTheme;
  readonly focusedNodeId?: bigint | null;
  /** Logical caret/selection offsets; the frame renders the active endpoint as a caret. */
  readonly inputSelection?: InputCursorSelection | null;
  /** Optional immutable-scene delta hint forwarded to the core render cache. */
  readonly dirtyNodeIds?: readonly (string | bigint)[];
  /** Base revision for the dirty-node hint; defaults to the projected scene base. */
  readonly dirtyBaseRevision?: bigint | string | null;
  readonly styleEnvironment?: StyleEnvironment;
  /** Optional app-owned core cache; the default cache is bounded and shared. */
  readonly renderCache?: SceneRenderCache;
}

export interface RenderedElement {
  readonly scene: SceneSnapshot;
  readonly result: SceneRenderResult;
  readonly cellFrame: CellFrame;
  /**
   * The complete interaction projection produced with the frame.  Keeping
   * this beside the frame makes the canonical topology available to hosts and
   * adapters without asking each consumer to rebuild focus or hit metadata.
   */
  readonly interaction: SceneRenderInteraction;
}

/** Projects JSX and delegates layout, Unicode, interaction, and framing to core. */
export function renderElement(
  element: UIElement,
  options: SceneRenderOptions,
): ContractResult<RenderedElement> {
  const projected = projectElementCached(element, options);
  if (!projected.ok) return projected;
  const inputSelection =
    options.inputSelection === undefined
      ? projected.value.inputSelections.get(String(options.focusedNodeId ?? ""))
      : options.inputSelection;
  const result = renderSceneWithCache(element, projected.value.scene, options, inputSelection);
  if (!result.ok) return result;
  return contractSuccess(
    Object.freeze({
      cellFrame: result.value.frame,
      interaction: interactionProjection(result.value),
      result: result.value,
      scene: projected.value.scene,
    }),
  );
}

interface ProjectionCacheEntry {
  readonly focusedNodeId: bigint | null;
  readonly sessionGeneration: bigint;
  readonly styleEnvironmentKey: string;
  readonly styleStateKey: string | null;
  readonly theme: StyleTheme | undefined;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly projected: ProjectedElement;
}

function projectElementCached(
  element: UIElement,
  options: SceneRenderOptions,
): ContractResult<ProjectedElement> {
  // Viewport factories are intentionally resolved on every call. Their
  // output may depend on caller-owned state even when the factory element is
  // referentially stable; retaining it would violate revision invalidation.
  if (element.kind === "fragment" || !isImmutableElement(element)) {
    return projectElementWithMetadata(element, options);
  }

  const cached = projectionCache.get(element);
  if (cached !== undefined && projectionCacheMatches(cached, options)) {
    return contractSuccess(rebaseProjection(cached.projected, options));
  }
  const projected = projectElementWithMetadata(element, options);
  if (!projected.ok) return projected;
  projectionCache.set(element, {
    focusedNodeId: options.focusedNodeId ?? null,
    projected: projected.value,
    sessionGeneration: options.sessionGeneration,
    styleEnvironmentKey: styleEnvironmentKey(options.styleEnvironment),
    styleStateKey: styleStateKey(options.styleState),
    theme: options.theme,
    viewport: options.viewport,
  });
  return projected;
}

function projectionCacheMatches(
  cached: ProjectionCacheEntry,
  options: SceneRenderOptions,
): boolean {
  return (
    cached.focusedNodeId === (options.focusedNodeId ?? null) &&
    cached.sessionGeneration === options.sessionGeneration &&
    cached.styleEnvironmentKey === styleEnvironmentKey(options.styleEnvironment) &&
    cached.styleStateKey === styleStateKey(options.styleState) &&
    cached.theme === options.theme &&
    cached.viewport.columns === options.viewport.columns &&
    cached.viewport.rows === options.viewport.rows
  );
}

function styleStateKey(state: SceneProjectionOptions["styleState"]): string | null {
  if (state === undefined) return null;
  if (isImmutableStyleState(state)) {
    const existing = styleStateTokens.get(state);
    if (existing !== undefined) return `identity:${String(existing)}`;
    const token = nextStyleStateToken++;
    styleStateTokens.set(state, token);
    return `identity:${String(token)}`;
  }
  const nodes = Object.keys(state.states)
    .toSorted()
    .map((id) => {
      const value = state.states[id];
      return value === undefined ? id : `${id}:${styleStateFlags(value)}`;
    });
  return [
    state.focusedNodeId?.toString(10) ?? "",
    state.hoveredNodeId?.toString(10) ?? "",
    state.selectedNodeIds.map((id) => id.toString(10)).join(","),
    state.activeNodeIds.map((id) => id.toString(10)).join(","),
    nodes.join(";"),
  ].join("|");
}

function isImmutableElement(element: UIElement): boolean {
  if (immutableElements.has(element)) return true;
  if (mutableElements.has(element)) return false;
  const immutable = isDeeplyFrozen(element);
  (immutable ? immutableElements : mutableElements).add(element);
  return immutable;
}

function isImmutableStyleState(state: NonNullable<SceneProjectionOptions["styleState"]>): boolean {
  if (immutableStyleStates.has(state)) return true;
  if (mutableStyleStates.has(state)) return false;
  const immutable = isDeeplyFrozen(state);
  (immutable ? immutableStyleStates : mutableStyleStates).add(state);
  return immutable;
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

function styleStateFlags(state: {
  readonly active: boolean;
  readonly disabled: boolean;
  readonly focus: boolean;
  readonly focusWithin: boolean;
  readonly hover?: boolean;
  readonly selected: boolean;
}): string {
  return [
    state.active ? "a" : "",
    state.disabled ? "d" : "",
    state.focus ? "f" : "",
    state.focusWithin ? "w" : "",
    state.hover ? "h" : "",
    state.selected ? "s" : "",
  ].join("");
}

function styleEnvironmentKey(environment: StyleEnvironment | undefined): string {
  if (environment === undefined) return "";
  return [
    environment.ascii ? "1" : "0",
    environment.colorDepth ?? "",
    environment.colorScheme ?? "",
    environment.mouse ? "1" : "0",
    environment.noColor ? "1" : "0",
    environment.reducedMotion ? "1" : "0",
  ].join("|");
}

function rebaseProjection(
  projected: ProjectedElement,
  options: SceneRenderOptions,
): ProjectedElement {
  const scene = projected.scene;
  const baseRevision = options.baseRevision === null ? null : String(options.baseRevision);
  const revision = String(options.revision);
  const sessionGeneration = String(options.sessionGeneration);
  if (
    scene.baseRevision === baseRevision &&
    scene.revision === revision &&
    scene.sessionGeneration === sessionGeneration
  ) {
    return projected;
  }
  return Object.freeze({
    inputSelections: projected.inputSelections,
    scene: Object.freeze({
      ...scene,
      baseRevision,
      revision,
      sessionGeneration,
    }),
  });
}

function renderSceneWithCache(
  element: UIElement,
  scene: SceneSnapshot,
  options: SceneRenderOptions,
  inputSelection: InputCursorSelection | null | undefined,
): ContractResult<SceneRenderResult> {
  const coreOptions = {
    viewport: options.viewport,
    profile: options.unicodeProfile,
    themeProfileHash: options.themeProfileHash,
    focusedNodeId: options.focusedNodeId ?? null,
    inputSelection,
    dirtyNodeIds: options.dirtyNodeIds,
    dirtyBaseRevision: options.dirtyBaseRevision,
    styleEnvironment: options.styleEnvironment,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
  };
  return (options.renderCache ?? defaultElementRenderCache(element)).render(scene, coreOptions);
}

function defaultElementRenderCache(element: UIElement): SceneRenderCache {
  const existing = DEFAULT_ELEMENT_RENDER_CACHES.get(element);
  if (existing !== undefined) return existing;
  const cache = createSceneRenderCache({ maxEntries: 128 });
  DEFAULT_ELEMENT_RENDER_CACHES.set(element, cache);
  return cache;
}

/** Renders an already projected scene through the public core renderer. */
export function renderScene(
  scene: SceneSnapshot,
  options: Pick<
    SceneRenderOptions,
    | "viewport"
    | "unicodeProfile"
    | "themeProfileHash"
    | "focusedNodeId"
    | "inputSelection"
    | "dirtyNodeIds"
    | "dirtyBaseRevision"
    | "styleEnvironment"
    | "theme"
  >,
): ContractResult<SceneRenderResult> {
  const coreOptions = {
    viewport: options.viewport,
    profile: options.unicodeProfile,
    themeProfileHash: options.themeProfileHash,
    focusedNodeId: options.focusedNodeId ?? null,
    inputSelection: options.inputSelection,
    dirtyNodeIds: options.dirtyNodeIds,
    dirtyBaseRevision: options.dirtyBaseRevision,
    styleEnvironment: options.styleEnvironment,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
  };
  return renderCoreScene(scene, coreOptions);
}

function interactionProjection(result: SceneRenderResult): SceneRenderInteraction {
  return Object.freeze({
    bindings: result.bindings,
    commandTargets: result.commandTargets,
    focusOrder: result.focusOrder,
    focusScopes: result.focusScopes,
    hitRegions: result.hitRegions,
    parents: result.parents,
    targets: result.targets,
  });
}
