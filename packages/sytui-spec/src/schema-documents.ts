type JsonSchemaPrimitive = boolean | number | string | null;

interface JsonSchemaMap {
  readonly [key: string]: JsonSchemaNode;
}

export interface JsonSchemaNode {
  readonly $ref?: string;
  readonly type?: "array" | "boolean" | "integer" | "null" | "number" | "object" | "string";
  readonly const?: JsonSchemaPrimitive;
  readonly enum?: readonly JsonSchemaPrimitive[];
  readonly oneOf?: readonly JsonSchemaNode[];
  readonly properties?: JsonSchemaMap;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
  readonly items?: JsonSchemaNode;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface JsonSchemaDocument extends JsonSchemaNode {
  readonly $schema: "https://json-schema.org/draft/2020-12/schema";
  readonly $id: string;
  readonly title: string;
  readonly $defs: JsonSchemaMap;
}

const MAX_LIST = 65_536;
const MAX_TEXT = 1_048_576;
const MAX_DIMENSION = 1_000_000;
const MAX_SAFE_CONTRACT_INTEGER = Number.MAX_SAFE_INTEGER;
const UINT64_PATTERN = "^(0|[1-9][0-9]{0,19})$";
const SHA256_PATTERN = "^[0-9a-f]{64}$";
const IDENTIFIER_PATTERN = "^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$";
const REVISION_PATTERN = "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$";
const BASE64_PATTERN = "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$";

function object(
  properties: JsonSchemaMap,
  required: readonly string[] = Object.keys(properties),
): JsonSchemaNode {
  return { type: "object", properties, required, additionalProperties: false };
}

function array(
  items: JsonSchemaNode,
  options: Readonly<{
    readonly minItems?: number;
    readonly maxItems?: number;
    readonly uniqueItems?: boolean;
  }> = {},
): JsonSchemaNode {
  return {
    type: "array",
    items,
    minItems: options.minItems ?? 0,
    maxItems: options.maxItems ?? MAX_LIST,
    ...(options.uniqueItems === undefined ? {} : { uniqueItems: options.uniqueItems }),
  };
}

function string(
  options: Readonly<{
    readonly minLength?: number;
    readonly maxLength?: number;
    readonly pattern?: string;
  }> = {},
): JsonSchemaNode {
  return {
    type: "string",
    minLength: options.minLength ?? 0,
    maxLength: options.maxLength ?? MAX_TEXT,
    ...(options.pattern === undefined ? {} : { pattern: options.pattern }),
  };
}

function integer(minimum = 0, maximum = MAX_SAFE_CONTRACT_INTEGER): JsonSchemaNode {
  return { type: "integer", minimum, maximum };
}

function enumeration(...values: readonly string[]): JsonSchemaNode {
  return { type: "string", enum: values };
}

function literal(value: JsonSchemaPrimitive): JsonSchemaNode {
  return { const: value };
}

function reference(name: string): JsonSchemaNode {
  return { $ref: `#/$defs/${name}` };
}

function nullable(value: JsonSchemaNode): JsonSchemaNode {
  return { oneOf: [value, { type: "null" }] };
}

function document(
  id: string,
  title: string,
  root: string,
  definitions: JsonSchemaMap,
): JsonSchemaDocument {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: `https://sytui.dev/spec/0.2/${id}.schema.json`,
    title,
    $ref: `#/$defs/${root}`,
    $defs: definitions,
  };
}

function deepFreeze<Value extends object>(value: Value): Value {
  if (Object.isFrozen(value)) return value;
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    const child: unknown = descriptor.value;
    if (typeof child === "object" && child !== null) deepFreeze(child);
  }
  return Object.freeze(value);
}

const COMMON_DEFINITIONS: JsonSchemaMap = {
  Uint64: string({ minLength: 1, maxLength: 20, pattern: UINT64_PATTERN }),
  Sha256: string({ minLength: 64, maxLength: 64, pattern: SHA256_PATTERN }),
  Identifier: string({ minLength: 1, maxLength: 128, pattern: IDENTIFIER_PATTERN }),
  ContractIdentity: object({
    contractId: literal("sytui.core"),
    revision: literal("0.2"),
  }),
  Viewport: object({ columns: integer(0, MAX_DIMENSION), rows: integer(0, MAX_DIMENSION) }),
};

const SEMANTIC_STATE = object({
  checked: nullable({ type: "boolean" }),
  disabled: { type: "boolean" },
  expanded: nullable({ type: "boolean" }),
  selected: { type: "boolean" },
});

const SEMANTIC_ROLE = enumeration(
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
);

const SEMANTIC_INPUT = object({
  role: SEMANTIC_ROLE,
  name: string({ maxLength: 4096 }),
  description: nullable(string({ maxLength: 16_384 })),
  value: nullable(string({ maxLength: 65_536 })),
  state: reference("SemanticState"),
  relationships: array(reference("Uint64"), { uniqueItems: true }),
  live: enumeration("assertive", "off", "polite"),
  sensitive: { type: "boolean" },
});

const RESOURCE_PROFILE = object({
  profileId: reference("Identifier"),
  revision: literal("0.1"),
  memoryBytes: integer(1),
  stackBytes: integer(1),
  executionMicros: integer(1),
  hostCallMicros: integer(1),
  messageBytes: integer(1),
  sceneNodes: integer(1, MAX_LIST),
  sceneDepth: integer(1, 4096),
  pendingTasks: integer(0, MAX_LIST),
  eventsPerSecond: integer(1, MAX_LIST),
  outputBytes: integer(1),
  terminalOperations: integer(0, MAX_LIST),
  writeBoundaries: integer(0, MAX_LIST),
  persistentStateBytes: integer(0),
  restartsPerMinute: integer(0, MAX_LIST),
});

const CAPABILITY_REQUEST = object({
  capability: reference("Identifier"),
  required: { type: "boolean" },
  scope: reference("Identifier"),
});

const FAILURE_RECORD = object({
  code: reference("Identifier"),
  class: enumeration(
    "cancelled",
    "contract-mismatch",
    "host-failure",
    "internal-invariant",
    "invalid-input",
    "resource-limit",
    "security-refusal",
    "stale-generation",
    "terminal-desynchronized",
    "unavailable-capability",
  ),
  operation: reference("Identifier"),
  severity: enumeration("error", "fatal", "warning"),
  retryability: enumeration("after-correction", "bounded", "never"),
  remedy: string({ minLength: 1, maxLength: 512 }),
  terminalOutcome: enumeration(
    "cancelled",
    "completed",
    "desynchronized",
    "failed",
    "rejected",
    "unavailable",
  ),
  contractId: nullable(reference("Identifier")),
  contractRevision: nullable(string({ minLength: 3, maxLength: 64, pattern: REVISION_PATTERN })),
  instanceId: nullable(reference("Uint64")),
  generation: nullable(reference("Uint64")),
  correlationId: nullable(reference("Uint64")),
  traceId: nullable(reference("Uint64")),
  committedRevision: nullable(reference("Uint64")),
  cause: nullable(
    object({
      kind: enumeration("error", "unknown"),
      name: enumeration("Error", "unknown"),
      messageLength: nullable(integer(0, MAX_TEXT)),
      redacted: literal(true),
    }),
  ),
  redacted: literal(true),
});

const FEATURE_REVISION = object({
  featureId: reference("Identifier"),
  revision: literal("0.1"),
});

const CONTRACT_REVISION_RECORD = object({
  contractId: enumeration(
    "sytui.core",
    "events",
    "CellFrame",
    "TerminalTransaction",
    "accessibility",
    "scenarios",
    "traces",
  ),
  revision: literal("0.2"),
  semanticHash: reference("Sha256"),
  schemaHash: reference("Sha256"),
  vectorSetDigest: reference("Sha256"),
});

const COMPATIBILITY_AXES = object({
  package: literal("exact-semver-independent"),
  spec: literal("exact-v0"),
  adapter: literal("exact-v0"),
  feature: literal("required-refuses-optional-degrades"),
  profile: literal("exact-profile-id"),
  capability: literal("observed-route-evidence"),
});

const CONTRACT_ARTIFACT_DIGESTS = object({
  canonicalValues: reference("Sha256"),
  compatibilityMatrix: reference("Sha256"),
  invalidFixtures: reference("Sha256"),
});

const CONTRACT_MANIFEST = object({
  contractId: literal("sytui.core"),
  revision: literal("0.2"),
  hashAlgorithm: literal("sha256"),
  semanticHash: reference("Sha256"),
  schemaHashes: object({
    "sytui.core": reference("Sha256"),
    events: reference("Sha256"),
    CellFrame: reference("Sha256"),
    TerminalTransaction: reference("Sha256"),
    accessibility: reference("Sha256"),
    scenarios: reference("Sha256"),
    traces: reference("Sha256"),
  }),
  vectorSetDigest: reference("Sha256"),
  artifactDigests: reference("ContractArtifactDigests"),
  requiredFeatures: array(reference("FeatureRevision"), { maxItems: 64 }),
  optionalFeatures: array(reference("FeatureRevision"), { maxItems: 64 }),
  revisions: array(reference("ContractRevisionRecord"), { minItems: 7, maxItems: 7 }),
  compatibilityAxes: reference("CompatibilityAxes"),
  manifestDigest: reference("Sha256"),
});

const ROUTE_HOP = object({
  kind: enumeration("conpty", "screen", "ssh", "terminal", "tmux", "zellij"),
  name: string({ minLength: 1, maxLength: 128 }),
  version: nullable(string({ minLength: 1, maxLength: 128 })),
  configurationHash: nullable(reference("Sha256")),
});

const ROUTE_EVIDENCE = object({
  routeId: reference("Identifier"),
  routeGeneration: reference("Uint64"),
  observedAt: reference("Uint64"),
  topology: array(reference("RouteHop"), { minItems: 1, maxItems: 32 }),
});

const CAPABILITY_EVIDENCE = object({
  feature: reference("Identifier"),
  state: enumeration("disabled", "observed", "unknown", "unsupported"),
  source: enumeration("configuration", "environment", "probe", "route-observation", "user"),
  routeGeneration: reference("Uint64"),
  recognition: enumeration("confirmed", "unknown"),
  conflict: { type: "boolean" },
});

const CAPABILITY_SNAPSHOT = object({
  routeGeneration: reference("Uint64"),
  evidence: array(reference("CapabilityEvidence"), { uniqueItems: true }),
});

const LENGTH_VALUE: JsonSchemaNode = {
  oneOf: [
    object({ kind: literal("auto") }),
    object({ kind: literal("cells"), value: integer(0, MAX_DIMENSION) }),
    object({ kind: literal("percent"), basisPoints: integer(0, 100_000) }),
    object({ kind: literal("fraction"), weight: integer(1, 1_000_000) }),
  ],
};

const DECLARED_STYLE = object({
  layout: object({
    direction: enumeration("column", "row"),
    width: reference("LengthValue"),
    height: reference("LengthValue"),
    gap: integer(0, MAX_DIMENSION),
    padding: integer(0, MAX_DIMENSION),
    overflow: enumeration("clip", "scroll", "visible"),
  }),
  paint: object({
    foreground: reference("Identifier"),
    background: reference("Identifier"),
    emphasis: array(enumeration("bold", "dim", "inverse", "italic", "underline"), {
      maxItems: 5,
      uniqueItems: true,
    }),
  }),
  interaction: object({
    disabled: { type: "boolean" },
    focusable: { type: "boolean" },
    pointerEvents: enumeration("auto", "none"),
  }),
});

const ACTION_BINDING = object({
  actionId: reference("Uint64"),
  commandId: reference("Identifier"),
  title: string({ minLength: 1, maxLength: 256 }),
  disabled: { type: "boolean" },
  keyboardRoutes: array(
    object({ keys: array(string({ minLength: 1, maxLength: 64 }), { minItems: 1, maxItems: 8 }) }),
    { minItems: 1, maxItems: 64 },
  ),
  pointerRoutes: array(
    object({
      gesture: enumeration("activate", "context", "drag", "scroll"),
      button: nullable(enumeration("auxiliary", "primary", "secondary")),
    }),
    { minItems: 1, maxItems: 64 },
  ),
});

const PRIMITIVE_PROPS: JsonSchemaNode = {
  oneOf: [
    object({ kind: literal("view"), label: nullable(string({ maxLength: 4096 })) }),
    object({ kind: literal("text"), text: string(), selectable: { type: "boolean" } }),
    object({
      kind: literal("input"),
      value: string(),
      placeholder: string({ maxLength: 4096 }),
      multiline: { type: "boolean" },
    }),
    object({
      kind: literal("scroll-area"),
      offsetColumn: integer(0, MAX_DIMENSION),
      offsetRow: integer(0, MAX_DIMENSION),
    }),
    object({ kind: literal("portal") }),
    object({
      kind: literal("overlay"),
      layer: enumeration("chrome", "modal", "popover", "system"),
    }),
    object({
      kind: literal("custom-surface"),
      protocol: reference("Identifier"),
      alt: string({ minLength: 1, maxLength: 16_384 }),
    }),
  ],
};

const SCENE_NODE = object({
  id: reference("Uint64"),
  kind: enumeration("CustomSurface", "Input", "Overlay", "Portal", "ScrollArea", "Text", "View"),
  children: array(reference("Uint64"), { uniqueItems: true }),
  props: reference("PrimitiveProps"),
  style: reference("DeclaredStyle"),
  semantics: nullable(reference("SemanticInput")),
  bindings: array(reference("ActionBinding")),
  portalTarget: nullable(reference("Uint64")),
});

const EXTENSION_MANIFEST = object({
  manifestRevision: literal("0.1"),
  packageId: reference("Identifier"),
  artifactVersion: string({ minLength: 1, maxLength: 128 }),
  artifactDigest: reference("Sha256"),
  contractId: literal("sytui.core"),
  contractRevision: literal("0.2"),
  semanticHash: reference("Sha256"),
  contributionId: reference("Identifier"),
  displayName: string({ minLength: 1, maxLength: 256 }),
  extensionClass: enumeration("backend", "component", "declarative", "library"),
  capabilityRequests: array(reference("CapabilityRequest"), { maxItems: 256 }),
  resourceProfile: reference("ResourceProfile"),
  stateSchemaRevision: reference("Uint64"),
  platforms: array(reference("Identifier"), { maxItems: 64, uniqueItems: true }),
  licenseExpression: string({ minLength: 1, maxLength: 256 }),
  publisher: object({
    name: string({ minLength: 1, maxLength: 256 }),
    source: string({ minLength: 1, maxLength: 2048 }),
  }),
  provenanceDigest: nullable(reference("Sha256")),
});

const TASK_OUTCOME: JsonSchemaNode = {
  oneOf: [
    object({
      kind: literal("completed"),
      taskId: reference("Uint64"),
      resultId: reference("Identifier"),
    }),
    object({
      kind: literal("cancelled"),
      taskId: reference("Uint64"),
      reason: string({ minLength: 1, maxLength: 512 }),
    }),
    object({
      kind: literal("unavailable"),
      taskId: reference("Uint64"),
      capability: reference("Identifier"),
    }),
    object({
      kind: literal("failed"),
      taskId: reference("Uint64"),
      failure: reference("FailureRecord"),
    }),
  ],
};

export const CORE_SCHEMA: JsonSchemaDocument = document(
  "sytui.core",
  "SyTUI scene contract",
  "SceneSnapshot",
  {
    ...COMMON_DEFINITIONS,
    SemanticState: SEMANTIC_STATE,
    SemanticInput: SEMANTIC_INPUT,
    LengthValue: LENGTH_VALUE,
    DeclaredStyle: DECLARED_STYLE,
    ActionBinding: ACTION_BINDING,
    PrimitiveProps: PRIMITIVE_PROPS,
    SceneSurface: object({
      id: reference("Uint64"),
      kind: enumeration("fixed", "fullscreen", "inline", "virtual"),
      columns: integer(0, MAX_DIMENSION),
      rows: integer(0, MAX_DIMENSION),
      ownership: enumeration("entire-viewport", "owned-region"),
    }),
    SurfaceRoot: object({ surfaceId: reference("Uint64"), nodeId: reference("Uint64") }),
    SceneNode: SCENE_NODE,
    SceneSnapshot: object({
      spec: reference("ContractIdentity"),
      sessionGeneration: reference("Uint64"),
      baseRevision: nullable(reference("Uint64")),
      revision: reference("Uint64"),
      surfaces: array(reference("SceneSurface"), { minItems: 1 }),
      roots: array(reference("SurfaceRoot"), { minItems: 1 }),
      nodes: array(reference("SceneNode"), { minItems: 1 }),
    }),
    ResourceProfile: RESOURCE_PROFILE,
    CapabilityRequest: CAPABILITY_REQUEST,
    FeatureRevision: FEATURE_REVISION,
    ContractRevisionRecord: CONTRACT_REVISION_RECORD,
    CompatibilityAxes: COMPATIBILITY_AXES,
    ContractArtifactDigests: CONTRACT_ARTIFACT_DIGESTS,
    ContractManifest: CONTRACT_MANIFEST,
    ExtensionManifest: EXTENSION_MANIFEST,
    FailureRecord: FAILURE_RECORD,
    TaskOutcome: TASK_OUTCOME,
  },
);

const SEMANTIC_EVENT: JsonSchemaNode = {
  oneOf: [
    object({
      kind: literal("keyboard"),
      sequence: reference("Uint64"),
      targetId: reference("Uint64"),
      key: string({ minLength: 1, maxLength: 64 }),
      modifiers: array(enumeration("alt", "control", "meta", "shift"), {
        maxItems: 4,
        uniqueItems: true,
      }),
    }),
    object({
      kind: literal("pointer"),
      sequence: reference("Uint64"),
      targetId: reference("Uint64"),
      gesture: enumeration("activate", "context", "drag", "scroll"),
      column: integer(0, MAX_DIMENSION),
      row: integer(0, MAX_DIMENSION),
    }),
    object({
      kind: literal("action"),
      sequence: reference("Uint64"),
      targetId: reference("Uint64"),
      actionId: reference("Uint64"),
      commandId: reference("Identifier"),
      inputRoute: enumeration("keyboard", "pointer", "programmatic"),
      outcome: enumeration("cancelled", "completed", "failed", "rejected"),
    }),
    object({
      kind: literal("lifecycle"),
      sequence: reference("Uint64"),
      state: enumeration("active", "closed", "closing", "desynchronized", "opening", "recovering"),
      outcome: enumeration("completed", "failed", "pending"),
    }),
    object({
      kind: literal("capability"),
      sequence: reference("Uint64"),
      feature: reference("Identifier"),
      state: enumeration("disabled", "observed", "unknown", "unsupported"),
      routeGeneration: reference("Uint64"),
    }),
  ],
};

export const EVENTS_SCHEMA: JsonSchemaDocument = document(
  "events",
  "SyTUI semantic event contract",
  "SemanticSnapshot",
  {
    ...COMMON_DEFINITIONS,
    SemanticState: SEMANTIC_STATE,
    SemanticInput: SEMANTIC_INPUT,
    EventsIdentity: object({ contractId: literal("events"), revision: literal("0.2") }),
    SemanticNodeProjection: object({
      id: reference("Uint64"),
      parentId: nullable(reference("Uint64")),
      semantics: reference("SemanticInput"),
      actionIds: array(reference("Uint64"), { uniqueItems: true }),
    }),
    SemanticEvent: SEMANTIC_EVENT,
    SemanticSnapshot: object({
      spec: reference("EventsIdentity"),
      sessionGeneration: reference("Uint64"),
      revision: reference("Uint64"),
      focusedNodeId: nullable(reference("Uint64")),
      selectedNodeIds: array(reference("Uint64"), { uniqueItems: true }),
      nodes: array(reference("SemanticNodeProjection")),
      trace: array(reference("SemanticEvent")),
    }),
  },
);

const FRAME_CELL: JsonSchemaNode = {
  oneOf: [
    object({
      kind: literal("empty"),
      styleId: reference("Uint64"),
      linkId: nullable(reference("Uint64")),
    }),
    object({ kind: literal("head"), spanId: reference("Uint64") }),
    object({
      kind: literal("continuation"),
      spanId: reference("Uint64"),
      headOffset: integer(1, MAX_DIMENSION),
    }),
  ],
};

export const CELL_FRAME_SCHEMA: JsonSchemaDocument = document(
  "CellFrame",
  "SyTUI complete cell frame contract",
  "CellFrame",
  {
    ...COMMON_DEFINITIONS,
    CellFrameIdentity: object({ contractId: literal("CellFrame"), revision: literal("0.2") }),
    CellStyle: object({
      id: reference("Uint64"),
      foreground: reference("Identifier"),
      background: reference("Identifier"),
      attributes: array(enumeration("bold", "dim", "inverse", "italic", "underline"), {
        maxItems: 5,
        uniqueItems: true,
      }),
    }),
    CellLink: object({ id: reference("Uint64"), uri: string({ minLength: 1, maxLength: 16_384 }) }),
    OwnerSpan: object({
      id: reference("Uint64"),
      row: integer(0, MAX_DIMENSION),
      startColumn: integer(0, MAX_DIMENSION),
      width: integer(1, MAX_DIMENSION),
      text: string({ minLength: 1 }),
      styleId: reference("Uint64"),
      linkId: nullable(reference("Uint64")),
      semanticOwner: reference("Uint64"),
      hitOwner: nullable(reference("Uint64")),
      sourceStart: nullable(integer()),
      sourceEnd: nullable(integer()),
    }),
    FrameCell: FRAME_CELL,
    CursorIntent: object({
      column: integer(0, MAX_DIMENSION),
      row: integer(0, MAX_DIMENSION),
      visible: { type: "boolean" },
      shape: enumeration("bar", "block", "underline"),
    }),
    CellFrame: object({
      spec: reference("CellFrameIdentity"),
      frameId: reference("Uint64"),
      sceneRevision: reference("Uint64"),
      columns: integer(0, MAX_DIMENSION),
      rows: integer(0, MAX_DIMENSION),
      unicodeProfileHash: reference("Sha256"),
      themeProfileHash: reference("Sha256"),
      cursor: nullable(reference("CursorIntent")),
      styles: array(reference("CellStyle")),
      links: array(reference("CellLink")),
      spans: array(reference("OwnerSpan")),
      cells: array(reference("FrameCell")),
      frameHash: reference("Sha256"),
    }),
  },
);

const MODE_LEASE = object({
  mode: enumeration("alternate-screen", "bracketed-paste", "cursor", "focus", "mouse", "raw"),
  count: integer(0, MAX_LIST),
  priorState: enumeration("disabled", "enabled", "unknown"),
  targetState: enumeration("disabled", "enabled"),
  state: enumeration("acquired", "released", "restoring"),
});

const TERMINAL_OPERATION: JsonSchemaNode = {
  oneOf: [
    object({
      kind: literal("cursor"),
      column: integer(0, MAX_DIMENSION),
      row: integer(0, MAX_DIMENSION),
    }),
    object({ kind: literal("style"), styleId: reference("Uint64") }),
    object({ kind: literal("text"), text: string() }),
    object({ kind: literal("erase"), cells: integer(0, MAX_DIMENSION) }),
    object({ kind: literal("link"), linkId: nullable(reference("Uint64")) }),
    object({
      kind: literal("feature"),
      feature: reference("Identifier"),
      enabled: { type: "boolean" },
    }),
  ],
};

export const TERMINAL_TRANSACTION_SCHEMA: JsonSchemaDocument = document(
  "TerminalTransaction",
  "SyTUI terminal transaction contract",
  "TerminalTransaction",
  {
    ...COMMON_DEFINITIONS,
    TerminalIdentity: object({
      contractId: literal("TerminalTransaction"),
      revision: literal("0.2"),
    }),
    RouteHop: ROUTE_HOP,
    RouteEvidence: ROUTE_EVIDENCE,
    CapabilityEvidence: CAPABILITY_EVIDENCE,
    CapabilitySnapshot: CAPABILITY_SNAPSHOT,
    ResourceProfile: RESOURCE_PROFILE,
    ModeLease: MODE_LEASE,
    TerminalOperation: TERMINAL_OPERATION,
    TerminalTransaction: object({
      spec: reference("TerminalIdentity"),
      transactionId: reference("Uint64"),
      baselineFrameId: nullable(reference("Uint64")),
      targetFrameId: reference("Uint64"),
      routeEvidence: reference("RouteEvidence"),
      capabilitySnapshot: reference("CapabilitySnapshot"),
      resourceProfile: reference("ResourceProfile"),
      modeEpoch: reference("Uint64"),
      operations: array(reference("TerminalOperation")),
      encodedBase64: string({ maxLength: MAX_TEXT, pattern: BASE64_PATTERN }),
      writeBoundaries: array(integer(0, MAX_SAFE_CONTRACT_INTEGER)),
      acceptedByteOffset: integer(0, MAX_SAFE_CONTRACT_INTEGER),
      writerState: enumeration(
        "desynchronized",
        "failed",
        "idle",
        "recovering",
        "writerAccepted",
        "writing",
      ),
      recoveryState: enumeration("full-frame-required", "none", "reconciling", "restored"),
      modeLeases: array(reference("ModeLease"), { maxItems: 64 }),
      outcome: enumeration("completed", "desynchronized", "failed", "pending"),
    }),
  },
);

const ACCESSIBILITY_NODE = object({
  id: reference("Uint64"),
  parentId: nullable(reference("Uint64")),
  role: SEMANTIC_ROLE,
  name: string({ maxLength: 4096 }),
  description: nullable(string({ maxLength: 16_384 })),
  value: nullable(string({ maxLength: 65_536 })),
  state: reference("SemanticState"),
  relationships: array(reference("Uint64"), { uniqueItems: true }),
  actions: array(enumeration("activate", "decrement", "focus", "increment", "set-value"), {
    maxItems: 5,
    uniqueItems: true,
  }),
  textRange: nullable(object({ start: integer(), end: integer() })),
  bounds: nullable(
    object({
      column: integer(0, MAX_DIMENSION),
      row: integer(0, MAX_DIMENSION),
      width: integer(0, MAX_DIMENSION),
      height: integer(0, MAX_DIMENSION),
      coordinateSpace: literal("surface-cells"),
    }),
  ),
  redacted: { type: "boolean" },
});

export const ACCESSIBILITY_SCHEMA: JsonSchemaDocument = document(
  "accessibility",
  "SyTUI accessibility projection contract",
  "AccessibilitySnapshot",
  {
    ...COMMON_DEFINITIONS,
    SemanticState: SEMANTIC_STATE,
    AccessibilityIdentity: object({
      contractId: literal("accessibility"),
      revision: literal("0.2"),
    }),
    AccessibilityNode: ACCESSIBILITY_NODE,
    AccessibilitySnapshot: object({
      spec: reference("AccessibilityIdentity"),
      sessionGeneration: reference("Uint64"),
      revision: reference("Uint64"),
      focusedNodeId: nullable(reference("Uint64")),
      nodes: array(reference("AccessibilityNode")),
      textualProjection: array(
        object({ nodeId: reference("Uint64"), order: integer(), text: string() }),
      ),
      liveUpdates: array(
        object({
          nodeId: reference("Uint64"),
          politeness: enumeration("assertive", "polite"),
          text: string({ maxLength: 16_384 }),
        }),
      ),
      fullResync: { type: "boolean" },
    }),
    BridgeAction: object({
      spec: reference("AccessibilityIdentity"),
      sessionGeneration: reference("Uint64"),
      revision: reference("Uint64"),
      nodeId: reference("Uint64"),
      action: enumeration("activate", "decrement", "focus", "increment", "set-value"),
      value: nullable(string({ maxLength: 65_536 })),
    }),
  },
);

const SCENARIO_EVENT: JsonSchemaNode = {
  oneOf: [
    object({
      kind: literal("input"),
      sequence: reference("Uint64"),
      virtualTimeMicros: reference("Uint64"),
      inputId: reference("Identifier"),
      route: enumeration("keyboard", "pointer"),
      commandId: reference("Identifier"),
    }),
    object({
      kind: literal("resize"),
      sequence: reference("Uint64"),
      virtualTimeMicros: reference("Uint64"),
      columns: integer(0, MAX_DIMENSION),
      rows: integer(0, MAX_DIMENSION),
      routeGeneration: reference("Uint64"),
    }),
    object({
      kind: literal("output-capacity"),
      sequence: reference("Uint64"),
      virtualTimeMicros: reference("Uint64"),
      bytes: integer(0),
    }),
    object({
      kind: literal("external-result"),
      sequence: reference("Uint64"),
      virtualTimeMicros: reference("Uint64"),
      resultId: reference("Identifier"),
      outcome: enumeration("cancelled", "completed", "failed", "unavailable"),
    }),
    object({
      kind: literal("fault"),
      sequence: reference("Uint64"),
      virtualTimeMicros: reference("Uint64"),
      faultId: reference("Identifier"),
      boundary: reference("Identifier"),
      atOffset: nullable(integer(0)),
    }),
    object({
      kind: literal("close"),
      sequence: reference("Uint64"),
      virtualTimeMicros: reference("Uint64"),
      reason: enumeration("cancelled", "failure", "normal"),
    }),
  ],
};

export const SCENARIOS_SCHEMA: JsonSchemaDocument = document(
  "scenarios",
  "SyTUI deterministic scenario contract",
  "Scenario",
  {
    ...COMMON_DEFINITIONS,
    ScenarioIdentity: object({ contractId: literal("scenarios"), revision: literal("0.2") }),
    RouteHop: ROUTE_HOP,
    RouteEvidence: ROUTE_EVIDENCE,
    CapabilityEvidence: CAPABILITY_EVIDENCE,
    CapabilitySnapshot: CAPABILITY_SNAPSHOT,
    ScenarioEvent: SCENARIO_EVENT,
    Scenario: object({
      spec: reference("ScenarioIdentity"),
      scenarioId: reference("Identifier"),
      contractHash: reference("Sha256"),
      seed: reference("Uint64"),
      initialViewport: reference("Viewport"),
      unicodeProfileHash: reference("Sha256"),
      themeHash: reference("Sha256"),
      routeEvidence: reference("RouteEvidence"),
      capabilitySnapshot: reference("CapabilitySnapshot"),
      events: array(reference("ScenarioEvent")),
      expectedOutcome: enumeration(
        "closed",
        "completed",
        "desynchronized",
        "failed",
        "unavailable",
      ),
    }),
  },
);

const BENCHMARK_ENVIRONMENT = object({
  environmentId: reference("Identifier"),
  os: string({ minLength: 1, maxLength: 128 }),
  architecture: string({ minLength: 1, maxLength: 128 }),
  cpu: string({ minLength: 1, maxLength: 512 }),
  memoryBytes: integer(1),
  runtime: string({ minLength: 1, maxLength: 128 }),
  compiler: string({ minLength: 1, maxLength: 128 }),
  powerPolicy: string({ minLength: 1, maxLength: 128 }),
  routeHash: reference("Sha256"),
  artifactHash: reference("Sha256"),
  clock: string({ minLength: 1, maxLength: 128 }),
});

const BENCHMARK_RESULT = object({
  benchmarkRevision: literal("0.1"),
  workloadId: enumeration(
    "W00",
    "W01",
    "W02",
    "W03",
    "W04",
    "W05",
    "W06",
    "W07",
    "W08",
    "W09",
    "W10",
    "W11",
  ),
  environmentId: reference("Identifier"),
  artifactHash: reference("Sha256"),
  correctnessHash: reference("Sha256"),
  status: enumeration("available", "failed", "unavailable"),
  samples: integer(0),
  p50Micros: integer(0),
  p95Micros: integer(0),
  p99Micros: integer(0),
  maxMicros: integer(0),
  cpuMicros: integer(0),
  allocations: integer(0),
  rssBytes: integer(0),
  queuePeak: integer(0),
  bytes: integer(0),
  writeCalls: integer(0),
  changedCells: integer(0),
});

export const TRACES_SCHEMA: JsonSchemaDocument = document(
  "traces",
  "SyTUI trace and benchmark evidence contract",
  "TraceRecord",
  {
    ...COMMON_DEFINITIONS,
    TracesIdentity: object({ contractId: literal("traces"), revision: literal("0.2") }),
    TraceRecord: object({
      spec: reference("TracesIdentity"),
      traceSchema: literal("0.1"),
      contractHash: reference("Sha256"),
      buildHash: reference("Sha256"),
      sessionId: reference("Uint64"),
      runId: reference("Uint64"),
      sequence: reference("Uint64"),
      monotonicMicros: reference("Uint64"),
      semanticRevision: reference("Uint64"),
      frameId: nullable(reference("Uint64")),
      routeGeneration: reference("Uint64"),
      boundary: reference("Identifier"),
      direction: enumeration("in", "internal", "out"),
      eventKind: reference("Identifier"),
      phase: reference("Identifier"),
      result: reference("Identifier"),
      errorCode: nullable(reference("Identifier")),
      viewport: reference("Viewport"),
      capabilityProfileHash: reference("Sha256"),
      unicodeProfileHash: reference("Sha256"),
      themeHash: reference("Sha256"),
      queueDepth: integer(0, MAX_LIST),
      bytesAttempted: integer(0),
      bytesAccepted: integer(0),
      droppedTraceRecords: integer(0),
    }),
    TraceGap: object({
      spec: reference("TracesIdentity"),
      traceSchema: literal("0.1"),
      sessionId: reference("Uint64"),
      runId: reference("Uint64"),
      fromSequence: reference("Uint64"),
      toSequence: reference("Uint64"),
      droppedRecords: integer(1),
      reason: enumeration("buffer-overflow", "disabled", "sampling"),
    }),
    BenchmarkEnvironment: BENCHMARK_ENVIRONMENT,
    BenchmarkResult: BENCHMARK_RESULT,
  },
);

export type ContractSchemaId =
  | "AccessibilitySnapshot"
  | "BenchmarkEnvironment"
  | "BenchmarkResult"
  | "BridgeAction"
  | "CapabilityRequest"
  | "CapabilitySnapshot"
  | "CellFrame"
  | "CompatibilityAxes"
  | "ContractManifest"
  | "ContractRevisionRecord"
  | "ExtensionManifest"
  | "FailureRecord"
  | "FeatureRevision"
  | "ModeLease"
  | "ResourceProfile"
  | "RouteEvidence"
  | "Scenario"
  | "SceneSnapshot"
  | "SemanticSnapshot"
  | "TaskOutcome"
  | "TerminalTransaction"
  | "TraceGap"
  | "TraceRecord";

export interface SchemaEntrypoint {
  readonly document:
    | "CellFrame"
    | "TerminalTransaction"
    | "accessibility"
    | "events"
    | "scenarios"
    | "sytui.core"
    | "traces";
  readonly definition: string;
}

export const SCHEMA_DOCUMENTS = deepFreeze({
  "sytui.core": CORE_SCHEMA,
  events: EVENTS_SCHEMA,
  CellFrame: CELL_FRAME_SCHEMA,
  TerminalTransaction: TERMINAL_TRANSACTION_SCHEMA,
  accessibility: ACCESSIBILITY_SCHEMA,
  scenarios: SCENARIOS_SCHEMA,
  traces: TRACES_SCHEMA,
});

export const SCHEMA_ENTRYPOINTS: Readonly<{
  readonly [key in ContractSchemaId]: SchemaEntrypoint;
}> = deepFreeze({
  AccessibilitySnapshot: { document: "accessibility", definition: "AccessibilitySnapshot" },
  BenchmarkEnvironment: { document: "traces", definition: "BenchmarkEnvironment" },
  BenchmarkResult: { document: "traces", definition: "BenchmarkResult" },
  BridgeAction: { document: "accessibility", definition: "BridgeAction" },
  CapabilityRequest: { document: "sytui.core", definition: "CapabilityRequest" },
  CapabilitySnapshot: { document: "TerminalTransaction", definition: "CapabilitySnapshot" },
  CellFrame: { document: "CellFrame", definition: "CellFrame" },
  CompatibilityAxes: { document: "sytui.core", definition: "CompatibilityAxes" },
  ContractManifest: { document: "sytui.core", definition: "ContractManifest" },
  ContractRevisionRecord: { document: "sytui.core", definition: "ContractRevisionRecord" },
  ExtensionManifest: { document: "sytui.core", definition: "ExtensionManifest" },
  FailureRecord: { document: "sytui.core", definition: "FailureRecord" },
  FeatureRevision: { document: "sytui.core", definition: "FeatureRevision" },
  ModeLease: { document: "TerminalTransaction", definition: "ModeLease" },
  ResourceProfile: { document: "sytui.core", definition: "ResourceProfile" },
  RouteEvidence: { document: "TerminalTransaction", definition: "RouteEvidence" },
  Scenario: { document: "scenarios", definition: "Scenario" },
  SceneSnapshot: { document: "sytui.core", definition: "SceneSnapshot" },
  SemanticSnapshot: { document: "events", definition: "SemanticSnapshot" },
  TaskOutcome: { document: "sytui.core", definition: "TaskOutcome" },
  TerminalTransaction: { document: "TerminalTransaction", definition: "TerminalTransaction" },
  TraceGap: { document: "traces", definition: "TraceGap" },
  TraceRecord: { document: "traces", definition: "TraceRecord" },
});

export function getContractSchemaDocument(schemaId: ContractSchemaId): JsonSchemaDocument {
  const entrypoint = SCHEMA_ENTRYPOINTS[schemaId];
  return SCHEMA_DOCUMENTS[entrypoint.document];
}

export function getContractSchemaNode(schemaId: ContractSchemaId): JsonSchemaNode {
  const entrypoint = SCHEMA_ENTRYPOINTS[schemaId];
  const documentValue = SCHEMA_DOCUMENTS[entrypoint.document];
  const node = documentValue.$defs[entrypoint.definition];
  if (node === undefined) throw new Error("schema entrypoint definition is missing");
  return node;
}
