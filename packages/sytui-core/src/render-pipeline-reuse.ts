import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  type AccessibilitySnapshot,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

import type { LayoutResult } from "./layout.ts";
import type { VisualLayer } from "./interaction.ts";
import type { SceneRenderInteraction } from "./render-artifacts.ts";
import type { NormalizedScene } from "./scene-admission.ts";
import type { RenderOptionsSnapshot, SceneLinkProjection } from "./render-pipeline.ts";

const MAX_REVISION = 18_446_744_073_709_551_615n;
const SCENE_SNAPSHOT_KEYS = new Set<string>([
  "baseRevision",
  "nodes",
  "revision",
  "roots",
  "sessionGeneration",
  "spec",
  "surfaces",
]);

export interface SceneRenderIdentity {
  readonly id: number;
  readonly normalized: NormalizedScene;
  readonly roots: SceneSnapshot["roots"];
  readonly sessionGeneration: string;
  readonly sourceBaseRevision: string | null;
  readonly sourceRevision: string;
  readonly sourceSpec: SceneSnapshot["spec"];
  readonly surfaces: SceneSnapshot["surfaces"];
}

export interface SceneRenderReusableContext {
  readonly accessibility: AccessibilitySnapshot;
  readonly focusedNodeKey: string;
  readonly hitOwners: ReadonlyMap<string, string | null>;
  readonly interaction: SceneRenderInteraction;
  readonly layers: ReadonlyMap<string, VisualLayer>;
  readonly layout: LayoutResult;
  readonly links: SceneLinkProjection;
  readonly nodes: ReadonlyMap<string, SceneNode>;
  readonly parents: ReadonlyMap<string, string>;
  readonly sceneRevision: string;
  readonly sourceNodes?: readonly SceneNode[];
  readonly sourceNodeIndexById?: ReadonlyMap<string, number>;
  readonly sourceRoot?: SceneNode;
  readonly sourceRoots?: SceneSnapshot["roots"];
  readonly sourceSessionGeneration?: string;
  readonly sourceSurfaces?: SceneSnapshot["surfaces"];
}

export interface SceneRenderReusePlan {
  readonly context: SceneRenderReusableContext;
  readonly nodes: ReadonlyMap<string, SceneNode>;
  readonly reuseAccessibility: boolean;
  readonly reuseHitOwners: boolean;
  readonly reuseInteraction: boolean;
  readonly reuseLayout: boolean;
  readonly reuseLayers: boolean;
  readonly reuseLinks: boolean;
  readonly reuseParents: boolean;
}

/** Build a reuse plan after an immutable caller supplied dirty set was admitted. */
export function createDirtySceneRenderReusePlan(
  context: SceneRenderReusableContext,
  scene: SceneSnapshot,
  admittedScene: SceneSnapshot,
  dirtyNodeIds: readonly string[],
): SceneRenderReusePlan | undefined {
  const previousNodes = context.sourceNodes;
  const indexes = context.sourceNodeIndexById;
  if (previousNodes === undefined || indexes === undefined) return undefined;
  let geometryDirty = false;
  let structureDirty = false;
  let layersDirty = false;
  let interactionDirty = false;
  let accessibilityDirty = false;
  let linksDirty = false;
  const updates = new Map<string, SceneNode>();

  for (const dirtyId of dirtyNodeIds) {
    const index = indexes.get(dirtyId);
    if (index === undefined) return undefined;
    const current = scene.nodes[index];
    const previous = previousNodes[index];
    const admitted = admittedScene.nodes[index];
    if (current === undefined || previous === undefined || admitted === undefined) return undefined;
    if (current.id !== dirtyId || previous.id !== dirtyId || admitted.id !== dirtyId)
      return undefined;
    if (current !== previous) updates.set(dirtyId, admitted);
    geometryDirty ||= fingerprint(previous, "geometry") !== fingerprint(current, "geometry");
    structureDirty ||= fingerprint(previous, "structure") !== fingerprint(current, "structure");
    layersDirty ||= fingerprint(previous, "layer") !== fingerprint(current, "layer");
    interactionDirty ||=
      fingerprint(previous, "interaction") !== fingerprint(current, "interaction");
    accessibilityDirty ||=
      fingerprint(previous, "accessibility") !== fingerprint(current, "accessibility");
    linksDirty ||= fingerprint(previous, "links") !== fingerprint(current, "links");
  }

  return Object.freeze({
    context,
    nodes: patchSceneNodes(context.nodes, updates),
    reuseAccessibility: !accessibilityDirty,
    reuseHitOwners: !geometryDirty && !structureDirty && !interactionDirty && !layersDirty,
    reuseInteraction: !geometryDirty && !structureDirty && !interactionDirty && !layersDirty,
    reuseLayout: !geometryDirty,
    reuseLayers: !layersDirty,
    reuseLinks: !linksDirty,
    reuseParents: !structureDirty,
  });
}

export interface RenderReuseCapture {
  context: SceneRenderReusableContext | undefined;
}

export function renderCacheKey(sceneHash: string, options: RenderOptionsSnapshot): string | null {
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
export function renderLayoutCacheKey(
  scene: SceneSnapshot,
  options: RenderOptionsSnapshot,
): string | null {
  const normalized = normalizeJsonValue({
    nodes: scene.nodes.map(layoutNodeProjection),
    profile: options.profile ?? null,
    roots: scene.roots,
    sessionGeneration: scene.sessionGeneration,
    styleEnvironment: {
      ascii: options.styleEnvironment.ascii ?? null,
      colorDepth: options.styleEnvironment.colorDepth ?? null,
      colorScheme: options.styleEnvironment.colorScheme ?? null,
      mouse: options.styleEnvironment.mouse ?? null,
      noColor: options.styleEnvironment.noColor ?? null,
      reducedMotion: options.styleEnvironment.reducedMotion ?? null,
    },
    surfaces: scene.surfaces,
    theme: options.theme ?? null,
    viewport: options.viewport,
  });
  if (!normalized.ok) return null;
  return sha256Text(serializeCanonicalJson(normalized.value));
}

export function cacheIdentifier(value: string | bigint | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return `${typeof value}:${value.toString()}`;
}

function cacheInputSelection(selection: RenderOptionsSnapshot["inputSelection"]): Readonly<{
  readonly cursor: number | null;
  readonly selectionEnd: number | null;
  readonly selectionStart: number | null;
  readonly viewport: Readonly<{ readonly leftColumn: number; readonly topLine: number }> | null;
}> {
  if (selection === undefined || selection === null) {
    throw new Error("cache input selection requires an explicit selection");
  }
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

export function findSceneIdentity(
  scene: SceneSnapshot,
  identities: ReadonlyMap<readonly SceneNode[], SceneRenderIdentity>,
): SceneRenderIdentity | null {
  try {
    if (!isFrozenSceneWrapper(scene)) return null;
    const identity = identities.get(scene.nodes);
    if (
      identity === undefined ||
      identity.roots !== scene.roots ||
      identity.surfaces !== scene.surfaces ||
      identity.sourceSpec !== scene.spec ||
      identity.sessionGeneration !== scene.sessionGeneration ||
      identity.sourceRevision !== scene.revision ||
      identity.sourceBaseRevision !== scene.baseRevision ||
      !isSafeRevision(scene.sessionGeneration) ||
      !isSafeRevision(scene.revision) ||
      (scene.baseRevision !== null && !isSafeRevision(scene.baseRevision))
    ) {
      return null;
    }
    return identity;
  } catch {
    // Any hostile proxy or descriptor trap falls through to complete admission.
    return null;
  }
}

export function retainSceneIdentity(
  scene: SceneSnapshot,
  normalized: NormalizedScene,
  identities: Map<readonly SceneNode[], SceneRenderIdentity>,
  maxEntries: number,
  id: number,
): SceneRenderIdentity | null {
  if (!Object.isFrozen(scene) || !isDeeplyFrozen(scene)) return null;
  if (identities.size >= maxEntries) {
    const oldest = identities.keys().next().value;
    if (oldest !== undefined) identities.delete(oldest);
  }
  const identity = Object.freeze({
    id,
    normalized,
    roots: scene.roots,
    sessionGeneration: scene.sessionGeneration,
    sourceBaseRevision: scene.baseRevision,
    sourceRevision: scene.revision,
    sourceSpec: scene.spec,
    surfaces: scene.surfaces,
  });
  identities.set(scene.nodes, identity);
  return identity;
}

export function sceneIdentityCacheKey(identity: SceneRenderIdentity, scene: SceneSnapshot): string {
  if (
    identity.sourceRevision === scene.revision &&
    identity.sourceBaseRevision === scene.baseRevision
  ) {
    return identity.normalized.semanticHash;
  }
  return `${identity.normalized.semanticHash}:base=${scene.baseRevision ?? "null"}:revision=${scene.revision}`;
}

export function sceneIdentityLayoutKey(
  identity: SceneRenderIdentity,
  options: RenderOptionsSnapshot,
): string {
  const theme = options.theme;
  const themeKey = theme === undefined ? "default" : JSON.stringify(theme);
  return [
    `identity:${String(identity.id)}`,
    options.profile ?? "default",
    String(options.viewport.columns),
    String(options.viewport.rows),
    options.styleEnvironment.ascii ? "ascii" : "unicode",
    options.styleEnvironment.colorDepth ?? "default-depth",
    options.styleEnvironment.colorScheme ?? "default-scheme",
    options.styleEnvironment.mouse ? "mouse" : "keyboard",
    options.styleEnvironment.noColor ? "no-color" : "color",
    options.styleEnvironment.reducedMotion ? "reduced-motion" : "motion",
    `theme:${themeKey}`,
  ].join("|");
}

export function retainReusableContext(
  key: string,
  context: SceneRenderReusableContext,
  contexts: Map<string, SceneRenderReusableContext>,
  maxEntries: number,
): void {
  if (contexts.size >= maxEntries && !contexts.has(key)) {
    const oldest = contexts.keys().next().value;
    if (oldest !== undefined) contexts.delete(oldest);
  }
  contexts.delete(key);
  contexts.set(key, context);
}

export function findRootContext(
  scene: SceneSnapshot,
  contexts: WeakMap<object, SceneRenderReusableContext>,
): SceneRenderReusableContext | undefined {
  const rootId = scene.roots[0]?.nodeId;
  if (rootId === undefined) return undefined;
  const root = scene.nodes.find((node) => node.id === rootId);
  return root === undefined ? undefined : contexts.get(root);
}

export function createIdentityReusePlan(context: SceneRenderReusableContext): SceneRenderReusePlan {
  return Object.freeze({
    context,
    nodes: context.nodes,
    reuseAccessibility: true,
    reuseHitOwners: true,
    reuseInteraction: true,
    reuseLayout: true,
    reuseLayers: true,
    reuseLinks: true,
    reuseParents: true,
  });
}

export function createSceneRenderReusePlan(
  context: SceneRenderReusableContext,
  scene: SceneSnapshot,
  admittedScene: SceneSnapshot,
): SceneRenderReusePlan | undefined {
  const previousNodes = context.sourceNodes;
  if (previousNodes === undefined || previousNodes.length !== scene.nodes.length) return undefined;
  const dirtyIds = new Set<string>();
  let geometryDirty = !sameSceneTopology(context, scene);
  let structureDirty = geometryDirty;
  let layersDirty = geometryDirty;
  let interactionDirty = geometryDirty;
  let accessibilityDirty = geometryDirty;
  let linksDirty = false;
  for (let index = 0; index < scene.nodes.length; index += 1) {
    const current = scene.nodes[index];
    const previous = previousNodes[index];
    const admitted = admittedScene.nodes[index];
    if (current === undefined || previous === undefined || admitted === undefined) return undefined;
    if (current.id !== previous.id) return undefined;
    if (current === previous) continue;
    dirtyIds.add(admitted.id);
    geometryDirty ||= fingerprint(previous, "geometry") !== fingerprint(current, "geometry");
    structureDirty ||= fingerprint(previous, "structure") !== fingerprint(current, "structure");
    layersDirty ||= fingerprint(previous, "layer") !== fingerprint(current, "layer");
    interactionDirty ||=
      fingerprint(previous, "interaction") !== fingerprint(current, "interaction");
    accessibilityDirty ||=
      fingerprint(previous, "accessibility") !== fingerprint(current, "accessibility");
    linksDirty ||= fingerprint(previous, "links") !== fingerprint(current, "links");
  }
  const updates = new Map<string, SceneNode>(
    admittedScene.nodes
      .filter((node) => dirtyIds.has(node.id))
      .map((node) => [node.id, node] as const),
  );
  return Object.freeze({
    context,
    nodes: patchSceneNodes(context.nodes, updates),
    reuseAccessibility: !accessibilityDirty,
    reuseHitOwners: !geometryDirty && !structureDirty && !interactionDirty && !layersDirty,
    reuseInteraction: !geometryDirty && !structureDirty && !interactionDirty && !layersDirty,
    reuseLayout: !geometryDirty,
    reuseLayers: !layersDirty,
    reuseLinks: !linksDirty,
    reuseParents: !structureDirty,
  });
}

export function retainSourceContext(
  scene: SceneSnapshot,
  context: SceneRenderReusableContext,
): SceneRenderReusableContext {
  const rootId = scene.roots[0]?.nodeId;
  const sourceRoot =
    rootId === undefined ? undefined : scene.nodes.find((node) => node.id === rootId);
  const sourceNodeIndexById = new Map<string, number>();
  for (let index = 0; index < scene.nodes.length; index += 1) {
    const node = scene.nodes[index];
    if (node !== undefined) sourceNodeIndexById.set(node.id, index);
  }
  return Object.freeze({
    ...context,
    sourceNodes: scene.nodes,
    sourceNodeIndexById,
    sourceRoot,
    sourceRoots: scene.roots,
    sourceSessionGeneration: scene.sessionGeneration,
    sourceSurfaces: scene.surfaces,
  });
}

type FingerprintPart =
  | "accessibility"
  | "geometry"
  | "interaction"
  | "layer"
  | "links"
  | "structure";

function sameSceneTopology(context: SceneRenderReusableContext, scene: SceneSnapshot): boolean {
  return (
    context.sourceSessionGeneration === scene.sessionGeneration &&
    JSON.stringify(context.sourceRoots) === JSON.stringify(scene.roots) &&
    JSON.stringify(context.sourceSurfaces) === JSON.stringify(scene.surfaces)
  );
}

function fingerprint(node: SceneNode, part: FingerprintPart): string {
  const fixed =
    (node.props.kind === "text" || node.props.kind === "input") &&
    node.style.layout.width.kind !== "auto" &&
    node.style.layout.height.kind !== "auto";
  const props = part === "geometry" && fixed ? fixedContentProps(node.props) : node.props;
  const value =
    part === "geometry"
      ? [node.kind, node.children, node.anchorId, node.portalTarget, node.style.layout, props]
      : part === "structure"
        ? [node.children, node.anchorId, node.portalTarget]
        : part === "layer"
          ? [node.props.kind, node.props.kind === "overlay" ? node.props.layer : null]
          : part === "interaction"
            ? [
                node.kind,
                node.style.interaction,
                node.bindings,
                node.semantics,
                interactionProps(node.props),
              ]
            : part === "accessibility"
              ? [node.children, node.props, node.style.interaction, node.bindings, node.semantics]
              : [node.semantics?.role === "link" ? node.semantics.value : null];
  return JSON.stringify(value);
}

function interactionProps(props: SceneNode["props"]): Readonly<Record<string, unknown>> {
  if (props.kind === "text")
    return { kind: props.kind, selectable: props.selectable, glyph: props.glyph ?? null };
  if (props.kind === "input")
    return { kind: props.kind, multiline: props.multiline, placeholder: props.placeholder };
  return props;
}

function patchSceneNodes(
  base: ReadonlyMap<string, SceneNode>,
  updates: ReadonlyMap<string, SceneNode>,
): ReadonlyMap<string, SceneNode> {
  if (updates.size === 0) return base;
  const materialized = (): ReadonlyMap<string, SceneNode> => {
    const merged = new Map<string, SceneNode>(base);
    for (const [key, value] of updates) merged.set(key, value);
    return merged;
  };
  const patched: ReadonlyMap<string, SceneNode> = {
    [Symbol.iterator]: (): MapIterator<[string, SceneNode]> => materialized().entries(),
    entries: (): MapIterator<[string, SceneNode]> => materialized().entries(),
    forEach: (callbackfn, thisArg): void => {
      materialized().forEach((value, key) => callbackfn.call(thisArg, value, key, patched));
    },
    get: (key: string): SceneNode | undefined => updates.get(key) ?? base.get(key),
    has: (key: string): boolean => base.has(key),
    keys: (): MapIterator<string> => materialized().keys(),
    size: base.size,
    values: (): MapIterator<SceneNode> => materialized().values(),
  };
  return patched;
}

function fixedContentProps(props: SceneNode["props"]): Readonly<Record<string, unknown>> {
  if (props.kind === "text") {
    return {
      kind: props.kind,
      selectable: props.selectable,
      ...(props.glyph === undefined ? {} : { glyph: props.glyph }),
    };
  }
  if (props.kind !== "input") return props;
  return { kind: props.kind, multiline: props.multiline, placeholder: props.placeholder };
}

function isFrozenSceneWrapper(scene: SceneSnapshot): boolean {
  if (!Object.isFrozen(scene)) return false;
  const prototype: unknown = Object.getPrototypeOf(scene);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Reflect.ownKeys(scene);
  if (keys.length !== SCENE_SNAPSHOT_KEYS.size) return false;
  for (const key of keys) {
    if (typeof key !== "string" || !SCENE_SNAPSHOT_KEYS.has(key)) return false;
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
  return true;
}

function isSafeRevision(value: unknown): value is string {
  return (
    typeof value === "string" && /^(?:0|[1-9][0-9]*)$/u.test(value) && BigInt(value) <= MAX_REVISION
  );
}

function isDeeplyFrozen(value: object, active = new WeakSet<object>()): boolean {
  if (!Object.isFrozen(value)) return false;
  if (active.has(value)) return true;
  active.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor) || descriptor.get !== undefined)
      return false;
    const child: unknown = descriptor.value;
    if (child !== null && typeof child === "object" && !isDeeplyFrozen(child, active)) return false;
  }
  return true;
}
