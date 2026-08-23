import {
  MAX_DIMENSION,
  array,
  document,
  enumeration,
  IDENTIFIER_PATTERN,
  integer,
  literal,
  nullable,
  object,
  reference,
  string,
} from "./schema-builders.ts";
import {
  CAPABILITY_REQUEST,
  COMMON_DEFINITIONS,
  COMPATIBILITY_AXES,
  CONTRACT_ARTIFACT_DIGESTS,
  CONTRACT_MANIFEST,
  CONTRACT_REVISION_RECORD,
  FAILURE_RECORD,
  FEATURE_REVISION,
  RESOURCE_PROFILE,
  SEMANTIC_INPUT,
  SEMANTIC_STATE,
} from "./schema-shared.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";

const CORE_COMMON_DEFINITIONS = {
  ...COMMON_DEFINITIONS,
  ContractIdentity: object({
    contractId: literal("sytui.core"),
    revision: literal("0.6"),
  }),
};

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
    object(
      {
        kind: literal("text"),
        text: string(),
        selectable: { type: "boolean" },
        glyph: string({ minLength: 1, maxLength: 128, pattern: IDENTIFIER_PATTERN }),
      },
      ["kind", "text", "selectable"],
    ),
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

const SCENE_NODE = object(
  {
    id: reference("Uint64"),
    kind: enumeration("CustomSurface", "Input", "Overlay", "Portal", "ScrollArea", "Text", "View"),
    children: array(reference("Uint64"), { uniqueItems: true }),
    props: reference("PrimitiveProps"),
    style: reference("DeclaredStyle"),
    semantics: nullable(reference("SemanticInput")),
    bindings: array(reference("ActionBinding")),
    portalTarget: nullable(reference("Uint64")),
    anchorId: reference("Uint64"),
  },
  ["id", "kind", "children", "props", "style", "semantics", "bindings", "portalTarget"],
);

const EXTENSION_MANIFEST = object({
  manifestRevision: literal("0.1"),
  packageId: reference("Identifier"),
  artifactVersion: string({ minLength: 1, maxLength: 128 }),
  artifactDigest: reference("Sha256"),
  contractId: literal("sytui.core"),
  contractRevision: literal("0.6"),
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
    ...CORE_COMMON_DEFINITIONS,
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
  "0.6",
);
