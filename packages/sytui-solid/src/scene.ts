import {
  SYTUI_CORE_REVISION,
  canonicalizeContractValue,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  validateContractValue,
  type ActionBinding,
  type ContractResult,
  type DeclaredStyle,
  type PrimitiveProps,
  type SceneNode,
  type SceneSnapshot,
  type SceneSurface,
  type SemanticInput,
  type SurfaceRoot,
} from "@sytui/spec";
import type { NormalizedScene, SceneIdScopes } from "@sytui/core";
import type { UIElement, UIPropValue } from "@sytui/jsx";

const MAX_DIMENSION = 32_768;
const MAX_NODES = 4_096;
const MAX_BINDINGS = 4_096;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)$/u;

export interface SceneProjectionOptions {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly baseRevision: bigint | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export function normalizeProjectedScene(scene: SceneSnapshot): ContractResult<NormalizedScene> {
  const validated = validateContractValue("SceneSnapshot", scene);
  if (!validated.ok) return validated;
  const canonical = canonicalizeContractValue("SceneSnapshot", validated.value);
  if (!canonical.ok) return canonical;
  const ids: SceneIdScopes = Object.freeze({
    surfaceIds: Object.freeze(scene.surfaces.map((surface) => surface.id)),
    nodeIds: Object.freeze(scene.nodes.map((node) => node.id)),
    actionIds: Object.freeze(
      scene.nodes.flatMap((node) => node.bindings.map((binding) => binding.actionId)),
    ),
  });
  return contractSuccess(
    Object.freeze({
      canonicalJson: canonical.value.canonicalJson,
      semanticHash: canonical.value.sha256,
      value: validated.value,
      ids,
    }),
  );
}

interface NodeDraft {
  readonly element: UIElement;
  readonly id: string;
  readonly children: string[];
  readonly node: SceneNode;
}

interface ProjectionState {
  readonly options: SceneProjectionOptions;
  readonly drafts: NodeDraft[];
  readonly usedNodeIds: Set<string>;
  readonly usedActionIds: Set<string>;
  readonly portalGroups: Map<string, string[]>;
  readonly portalSurfaceIds: Map<string, string>;
  readonly usedSurfaceIds: Set<string>;
}

interface FailureDetails {
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

const DEFAULT_STYLE: DeclaredStyle = Object.freeze({
  layout: Object.freeze({
    direction: "column",
    width: Object.freeze({ kind: "auto" }),
    height: Object.freeze({ kind: "auto" }),
    gap: 0,
    padding: 0,
    overflow: "visible",
  }),
  paint: Object.freeze({
    foreground: "default",
    background: "default",
    emphasis: Object.freeze([]),
  }),
  interaction: Object.freeze({
    disabled: false,
    focusable: false,
    pointerEvents: "auto",
  }),
});

const ROLE_VALUES: readonly SemanticInput["role"][] = [
  "application",
  "button",
  "chart",
  "dialog",
  "document",
  "grid",
  "heading",
  "link",
  "list",
  "listitem",
  "log",
  "menu",
  "menuitem",
  "progressbar",
  "region",
  "status",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "tree",
  "treeitem",
];

export function projectElement(
  element: UIElement,
  options: SceneProjectionOptions,
): ContractResult<SceneSnapshot> {
  try {
    validateProjectionOptions(options);
    const state: ProjectionState = {
      options,
      drafts: [],
      usedNodeIds: new Set<string>(),
      usedActionIds: new Set<string>(),
      portalGroups: new Map<string, string[]>(),
      portalSurfaceIds: new Map<string, string>(),
      usedSurfaceIds: new Set<string>(["1"]),
    };
    const rootId = walkElement(element, "0", state);
    let mainRootId = rootId;
    if (element.kind === "portal") {
      const target = stringValue(element.props.target) ?? "main";
      const group = state.portalGroups.get(target) ?? [];
      group.push(rootId);
      state.portalGroups.set(target, group);
      mainRootId = addSyntheticRoot(state, "main", null).id;
    }

    const surfaces: SceneSurface[] = [
      Object.freeze({
        id: "1",
        kind: "fullscreen",
        columns: options.viewport.columns,
        rows: options.viewport.rows,
        ownership: "entire-viewport",
      }),
    ];
    const roots: SurfaceRoot[] = [];
    roots.push(Object.freeze({ surfaceId: "1", nodeId: mainRootId }));

    const portalEntries = [...state.portalGroups.entries()];
    for (const [target, portalIds] of portalEntries) {
      const surfaceId = portalSurfaceId(target, state);
      const wrapper = addPortalRoot(state, target, surfaceId, portalIds);
      surfaces.push(
        Object.freeze({
          id: surfaceId,
          kind: "fixed",
          columns: options.viewport.columns,
          rows: options.viewport.rows,
          ownership: "owned-region",
        }),
      );
      roots.push(Object.freeze({ surfaceId, nodeId: wrapper }));
    }

    if (state.drafts.length > MAX_NODES) {
      return sceneFailure({
        expected: `at most ${MAX_NODES} scene nodes`,
        received: String(state.drafts.length),
        remedy: "reduce the Solid tree before committing a complete scene",
      });
    }
    const scene = Object.freeze({
      spec: Object.freeze({ contractId: "sytui.core" as const, revision: SYTUI_CORE_REVISION }),
      sessionGeneration: String(options.sessionGeneration),
      baseRevision: options.baseRevision === null ? null : String(options.baseRevision),
      revision: String(options.revision),
      surfaces: Object.freeze(surfaces),
      roots: Object.freeze(roots),
      nodes: Object.freeze(state.drafts.map((draft) => draft.node)),
    });
    const normalized = normalizeProjectedScene(scene);
    if (!normalized.ok) return normalized;
    return contractSuccess(scene);
  } catch (cause: unknown) {
    return sceneFailure({
      expected: "a bounded terminal primitive tree",
      received: describeCause(cause),
      remedy: "repair the terminal primitive props and retry the complete scene",
    });
  }
}

function validateProjectionOptions(options: SceneProjectionOptions): void {
  if (options.sessionGeneration < 0n || options.sessionGeneration > UINT64_MAX) {
    throw new ProjectionInputError("session generation is outside unsigned 64-bit range");
  }
  if (options.revision < 1n || options.revision > UINT64_MAX) {
    throw new ProjectionInputError("revision must be a positive unsigned 64-bit value");
  }
  if (
    options.baseRevision !== null &&
    (options.baseRevision < 0n || options.baseRevision > UINT64_MAX)
  ) {
    throw new ProjectionInputError("base revision is outside unsigned 64-bit range");
  }
  validateDimension(options.viewport.columns, "viewport columns");
  validateDimension(options.viewport.rows, "viewport rows");
}

function validateDimension(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DIMENSION) {
    throw new ProjectionInputError(`${label} is outside the supported cell range`);
  }
}

function walkElement(element: UIElement, path: string, state: ProjectionState): string {
  const id = nodeId(element, path, state.usedNodeIds);
  const children: string[] = [];
  const draftIndex = state.drafts.length;
  const node: SceneNode = Object.freeze({
    id,
    kind: primitiveKind(element),
    children: Object.freeze([]),
    props: primitiveProps(element, state.options.viewport.columns),
    style: declaredStyle(element.props.style),
    semantics: semanticInput(element, id),
    bindings: actionBindings(element, id, state),
    portalTarget:
      element.kind === "portal"
        ? portalSurfaceId(stringValue(element.props.target) ?? "main", state)
        : null,
  });
  const draft: NodeDraft = { element, id, children, node };
  state.drafts.push(draft);
  for (let index = 0; index < element.children.length; index += 1) {
    const child = element.children[index];
    if (child === undefined) continue;
    const childId = walkElement(child, `${path}.${index}`, state);
    const childDraft = state.drafts.find((candidate) => candidate.id === childId);
    if (childDraft?.element.kind === "portal") {
      const target = stringValue(childDraft.element.props.target) ?? "main";
      const group = state.portalGroups.get(target) ?? [];
      group.push(childId);
      state.portalGroups.set(target, group);
      continue;
    }
    children.push(childId);
  }
  const updatedNode = Object.freeze({ ...node, children: Object.freeze([...children]) });
  state.drafts[draftIndex] = { ...draft, node: updatedNode };
  return id;
}

function addSyntheticRoot(state: ProjectionState, seed: string, childId: string | null): NodeDraft {
  const id = nodeIdFromSeed(`synthetic:${seed}`, state.usedNodeIds);
  const children = childId === null ? [] : [childId];
  const node: SceneNode = Object.freeze({
    id,
    kind: "View",
    children: Object.freeze(children),
    props: Object.freeze({ kind: "view", label: null }),
    style: DEFAULT_STYLE,
    semantics: null,
    bindings: Object.freeze([]),
    portalTarget: null,
  });
  const draft: NodeDraft = {
    element: {
      kind: "view",
      key: null,
      props: Object.freeze({}),
      children: Object.freeze([]),
    },
    id,
    children,
    node,
  };
  state.drafts.unshift(draft);
  return draft;
}

function addPortalRoot(
  state: ProjectionState,
  target: string,
  surfaceId: string,
  portalIds: readonly string[],
): string {
  const id = nodeIdFromSeed(`portal-root:${target}:${surfaceId}`, state.usedNodeIds);
  const node: SceneNode = Object.freeze({
    id,
    kind: "View",
    children: Object.freeze([...portalIds]),
    props: Object.freeze({ kind: "view", label: null }),
    style: DEFAULT_STYLE,
    semantics: null,
    bindings: Object.freeze([]),
    portalTarget: null,
  });
  state.drafts.push({
    element: {
      kind: "view",
      key: null,
      props: Object.freeze({}),
      children: Object.freeze([]),
    },
    id,
    children: [...portalIds],
    node,
  });
  return id;
}

function primitiveKind(element: UIElement): SceneNode["kind"] {
  switch (element.kind) {
    case "custom-surface":
      return "CustomSurface";
    case "input":
      return "Input";
    case "overlay":
      return "Overlay";
    case "portal":
      return "Portal";
    case "scroll-area":
      return "ScrollArea";
    case "text":
      return "Text";
    case "view":
      return "View";
    case "fragment":
      return "View";
  }
}

function primitiveProps(element: UIElement, columns: number): PrimitiveProps {
  const props = element.props;
  const narrow = columns < 40;
  switch (element.kind) {
    case "custom-surface":
      return Object.freeze({
        kind: "custom-surface",
        protocol: stringValue(props.protocol) ?? "sytui.custom-surface/0.1",
        alt: stringValue(props.alt) ?? "custom surface",
      });
    case "input":
      return Object.freeze({
        kind: "input",
        value: responsiveString(props, "value", narrow) ?? "",
        placeholder: stringValue(props.placeholder) ?? "",
        multiline: booleanValue(props.multiline) ?? false,
      });
    case "overlay":
      return Object.freeze({ kind: "overlay", layer: layerValue(props.layer) });
    case "portal":
      return Object.freeze({ kind: "portal" });
    case "scroll-area":
      return Object.freeze({
        kind: "scroll-area",
        offsetColumn: nonNegativeInteger(props.offsetColumn) ?? 0,
        offsetRow: nonNegativeInteger(props.offsetRow) ?? 0,
      });
    case "text":
      return Object.freeze({
        kind: "text",
        text: responsiveString(props, "text", narrow) ?? "",
        selectable: booleanValue(props.selectable) ?? false,
      });
    case "view":
      return Object.freeze({
        kind: "view",
        label: responsiveString(props, "label", narrow),
      });
    case "fragment":
      return Object.freeze({ kind: "view", label: null });
  }
}

function responsiveString(
  props: Readonly<{ readonly [key: string]: UIPropValue }>,
  name: string,
  narrow: boolean,
): string | null {
  const responsive = recordValue(props.responsive);
  const responsiveName = narrow ? `narrow${capitalize(name)}` : `wide${capitalize(name)}`;
  return stringValue(responsive?.[responsiveName]) ?? stringValue(props[name]);
}

function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function declaredStyle(value: UIPropValue | undefined): DeclaredStyle {
  const source = recordValue(value);
  if (source === null) return DEFAULT_STYLE;
  const layout = recordValue(source.layout);
  const paint = recordValue(source.paint);
  const interaction = recordValue(source.interaction);
  const result: DeclaredStyle = {
    layout: Object.freeze({
      direction: layout?.direction === "row" ? "row" : "column",
      width: lengthValue(layout?.width),
      height: lengthValue(layout?.height),
      gap: nonNegativeInteger(layout?.gap) ?? 0,
      padding: nonNegativeInteger(layout?.padding) ?? 0,
      overflow: overflowValue(layout?.overflow),
    }),
    paint: Object.freeze({
      foreground: stringValue(paint?.foreground) ?? "default",
      background: stringValue(paint?.background) ?? "default",
      emphasis: emphasisValue(paint?.emphasis),
    }),
    interaction: Object.freeze({
      disabled: booleanValue(interaction?.disabled) ?? false,
      focusable: booleanValue(interaction?.focusable) ?? false,
      pointerEvents: interaction?.pointerEvents === "none" ? "none" : "auto",
    }),
  };
  return Object.freeze(result);
}

function lengthValue(value: UIPropValue | undefined): DeclaredStyle["layout"]["width"] {
  const source = recordValue(value);
  if (source === null) return Object.freeze({ kind: "auto" });
  const kind = stringValue(source.kind);
  if (kind === "cells")
    return Object.freeze({ kind: "cells", value: nonNegativeInteger(source.value) ?? 0 });
  if (kind === "percent")
    return Object.freeze({
      kind: "percent",
      basisPoints: nonNegativeInteger(source.basisPoints) ?? 0,
    });
  if (kind === "fraction")
    return Object.freeze({
      kind: "fraction",
      weight: Math.max(1, nonNegativeInteger(source.weight) ?? 1),
    });
  return Object.freeze({ kind: "auto" });
}

function overflowValue(value: UIPropValue | undefined): DeclaredStyle["layout"]["overflow"] {
  return value === "clip" || value === "scroll" ? value : "visible";
}

function emphasisValue(value: UIPropValue | undefined): DeclaredStyle["paint"]["emphasis"] {
  const values = arrayValue(value);
  if (values === null) return Object.freeze([]);
  const result: DeclaredStyle["paint"]["emphasis"][number][] = [];
  for (const item of values) {
    const name = stringValue(item);
    const emphasis = emphasisValueOf(name);
    if (emphasis !== null && !result.includes(emphasis)) result.push(emphasis);
  }
  return Object.freeze(result);
}

function emphasisValueOf(value: string | null): DeclaredStyle["paint"]["emphasis"][number] | null {
  if (
    value === "bold" ||
    value === "dim" ||
    value === "inverse" ||
    value === "italic" ||
    value === "underline"
  )
    return value;
  return null;
}

function semanticInput(element: UIElement, id: string): SemanticInput | null {
  const source = recordValue(element.props.semantics);
  if (source === null) return null;
  const role = semanticRole(stringValue(source.role));
  if (role === null) {
    throw new ProjectionInputError(`semantic role for node ${id} is unsupported`);
  }
  const stateValue = recordValue(source.state);
  const relationships = arrayValue(source.relationships) ?? [];
  return Object.freeze({
    role,
    name: stringValue(source.name) ?? labelForElement(element),
    description: stringValue(source.description),
    value: stringValue(source.value),
    state: Object.freeze({
      checked: triState(stateValue?.checked),
      disabled: booleanValue(stateValue?.disabled) ?? false,
      expanded: triState(stateValue?.expanded),
      selected: booleanValue(stateValue?.selected) ?? false,
    }),
    relationships: Object.freeze(
      relationships.map((value) => identifierValue(value, "relationship")),
    ),
    live: liveValue(source.live),
    sensitive: booleanValue(source.sensitive) ?? false,
  });
}

function actionBindings(
  element: UIElement,
  nodeIdentifier: string,
  state: ProjectionState,
): readonly ActionBinding[] {
  const values = arrayValue(element.props.bindings);
  if (values === null) return Object.freeze([]);
  if (values.length > MAX_BINDINGS)
    throw new ProjectionInputError("binding count exceeds the adapter limit");
  const result: ActionBinding[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = recordValue(values[index]);
    if (value === null) throw new ProjectionInputError("bindings must be bounded objects");
    const commandId = stringValue(value.commandId) ?? stringValue(value.command);
    if (commandId === null || !IDENTIFIER_PATTERN.test(commandId)) {
      throw new ProjectionInputError("bindings require a stable command ID");
    }
    const suppliedActionId = stringValue(value.actionId);
    const actionId =
      suppliedActionId === null
        ? nodeIdFromSeed(`action:${nodeIdentifier}:${commandId}:${index}`, state.usedActionIds)
        : identifierValue(suppliedActionId, "action ID", state.usedActionIds);
    const keyboardRoutes = routeKeys(value.keyboardRoutes, ["Enter"]);
    const pointerRoutes = pointerRoutesValue(value.pointerRoutes);
    result.push(
      Object.freeze({
        actionId,
        commandId,
        title: stringValue(value.title) ?? commandId,
        disabled: booleanValue(value.disabled) ?? false,
        keyboardRoutes: Object.freeze(keyboardRoutes),
        pointerRoutes: Object.freeze(pointerRoutes),
      }),
    );
  }
  return Object.freeze(result);
}

function routeKeys(
  value: UIPropValue | undefined,
  fallback: readonly string[],
): readonly { readonly keys: readonly string[] }[] {
  const routes = arrayValue(value);
  if (routes === null || routes.length === 0)
    return Object.freeze([{ keys: Object.freeze([...fallback]) }]);
  const result: { readonly keys: readonly string[] }[] = [];
  for (const route of routes) {
    const source = recordValue(route);
    const keys = arrayValue(source?.keys);
    if (keys === null || keys.length === 0)
      throw new ProjectionInputError("keyboard routes require keys");
    result.push(Object.freeze({ keys: Object.freeze(keys.map((key) => stringValue(key) ?? "")) }));
  }
  return Object.freeze(result);
}

function pointerRoutesValue(value: UIPropValue | undefined): readonly {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button: "auxiliary" | "primary" | "secondary" | null;
}[] {
  const routes = arrayValue(value);
  if (routes === null || routes.length === 0) {
    return Object.freeze([{ gesture: "activate", button: "primary" }]);
  }
  const result: {
    gesture: "activate" | "context" | "drag" | "scroll";
    button: "auxiliary" | "primary" | "secondary" | null;
  }[] = [];
  for (const route of routes) {
    const source = recordValue(route);
    const gesture = stringValue(source?.gesture);
    if (
      gesture !== "activate" &&
      gesture !== "context" &&
      gesture !== "drag" &&
      gesture !== "scroll"
    ) {
      throw new ProjectionInputError("pointer routes require a supported gesture");
    }
    const button = stringValue(source?.button);
    result.push(
      Object.freeze({
        gesture,
        button: button === "auxiliary" || button === "secondary" ? button : "primary",
      }),
    );
  }
  return Object.freeze(result);
}

function labelForElement(element: UIElement): string {
  return stringValue(element.props.label) ?? stringValue(element.props.text) ?? element.kind;
}

function nodeId(element: UIElement, path: string, used: Set<string>): string {
  const supplied = element.props.id;
  if (supplied !== undefined) return identifierValue(supplied, "node ID", used);
  return nodeIdFromSeed(`node:${element.key ?? path}`, used);
}

function semanticRole(value: string | null): SemanticInput["role"] | null {
  if (value === null) return null;
  for (const candidate of ROLE_VALUES) if (candidate === value) return candidate;
  return null;
}

function nodeIdFromSeed(seed: string, used: Set<string>): string {
  let value = fnv1a(seed);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const id = String(value === 0n ? 1n : value);
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
    value = value === UINT64_MAX ? 1n : value + 1n;
  }
  throw new ProjectionInputError("stable node ID collision exceeds the retry bound");
}

function identifierValue(value: UIPropValue, label: string, used?: Set<string>): string {
  const raw = typeof value === "bigint" ? String(value) : stringValue(value);
  if (raw === null || !DECIMAL_PATTERN.test(raw))
    throw new ProjectionInputError(`${label} must be decimal`);
  const normalized = String(BigInt(raw));
  if (BigInt(normalized) > UINT64_MAX)
    throw new ProjectionInputError(`${label} exceeds unsigned 64-bit range`);
  if (used !== undefined) {
    if (used.has(normalized)) throw new ProjectionInputError(`duplicate ${label} ${normalized}`);
    used.add(normalized);
  }
  return normalized;
}

function portalSurfaceId(target: string, state: ProjectionState): string {
  const existing = state.portalSurfaceIds.get(target);
  if (existing !== undefined) return existing;
  const value = fnv1a(`surface:${target}`);
  let candidate = String(value === 0n || value === 1n ? 2n : value);
  while (state.usedSurfaceIds.has(candidate))
    candidate = String(BigInt(candidate) === UINT64_MAX ? 2n : BigInt(candidate) + 1n);
  state.portalSurfaceIds.set(target, candidate);
  state.usedSurfaceIds.add(candidate);
  return candidate;
}

function recordValue(
  value: UIPropValue | undefined,
): Readonly<{ readonly [key: string]: UIPropValue }> | null {
  return value !== undefined && isRecordValue(value) ? value : null;
}

function isRecordValue(
  value: UIPropValue,
): value is Readonly<{ readonly [key: string]: UIPropValue }> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arrayValue(value: UIPropValue | undefined): readonly UIPropValue[] | null {
  return Array.isArray(value) ? value : null;
}

function stringValue(value: UIPropValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function booleanValue(value: UIPropValue | undefined): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function nonNegativeInteger(value: UIPropValue | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function layerValue(value: UIPropValue | undefined): "chrome" | "modal" | "popover" | "system" {
  return value === "chrome" || value === "modal" || value === "system" ? value : "popover";
}

function triState(value: UIPropValue | undefined): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function liveValue(value: UIPropValue | undefined): "assertive" | "off" | "polite" {
  return value === "assertive" || value === "polite" ? value : "off";
}

function fnv1a(value: string): bigint {
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  return hash;
}

function sceneFailure(details: FailureDetails): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [details.expected],
    received: [details.received],
    remedy: details.remedy,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `<${cause.name}>` : `<${typeof cause}>`;
}

class ProjectionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectionInputError";
  }
}
