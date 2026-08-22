import {
  IDENTIFIER_PATTERN,
  MAX_DIMENSION,
  MAX_LIST,
  MAX_TEXT,
  REVISION_PATTERN,
  SHA256_PATTERN,
  UINT64_PATTERN,
  array,
  enumeration,
  integer,
  literal,
  nullable,
  object,
  reference,
  string,
} from "./schema-builders.ts";
import type { JsonSchemaMap } from "./schema-types.ts";

export const COMMON_DEFINITIONS: JsonSchemaMap = {
  Uint64: string({ minLength: 1, maxLength: 20, pattern: UINT64_PATTERN }),
  Sha256: string({ minLength: 64, maxLength: 64, pattern: SHA256_PATTERN }),
  Identifier: string({ minLength: 1, maxLength: 128, pattern: IDENTIFIER_PATTERN }),
  ContractIdentity: object({
    contractId: literal("sytui.core"),
    revision: literal("0.2"),
  }),
  Viewport: object({ columns: integer(0, MAX_DIMENSION), rows: integer(0, MAX_DIMENSION) }),
};

export const SEMANTIC_STATE = object({
  checked: nullable({ type: "boolean" }),
  disabled: { type: "boolean" },
  expanded: nullable({ type: "boolean" }),
  selected: { type: "boolean" },
});

export const SEMANTIC_ROLE = enumeration(
  "application",
  "alert",
  "button",
  "checkbox",
  "chart",
  "cell",
  "columnheader",
  "combobox",
  "dialog",
  "document",
  "form",
  "grid",
  "heading",
  "link",
  "listbox",
  "list",
  "listitem",
  "log",
  "menu",
  "menuitem",
  "option",
  "progressbar",
  "radio",
  "region",
  "row",
  "separator",
  "status",
  "switch",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "toolbar",
  "tree",
  "treeitem",
);

export const SEMANTIC_INPUT = object({
  role: SEMANTIC_ROLE,
  name: string({ maxLength: 4096 }),
  description: nullable(string({ maxLength: 16_384 })),
  value: nullable(string({ maxLength: 65_536 })),
  state: reference("SemanticState"),
  relationships: array(reference("Uint64"), { uniqueItems: true }),
  live: enumeration("assertive", "off", "polite"),
  sensitive: { type: "boolean" },
});

export const RESOURCE_PROFILE = object({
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

export const CAPABILITY_REQUEST = object({
  capability: reference("Identifier"),
  required: { type: "boolean" },
  scope: reference("Identifier"),
});

export const FAILURE_RECORD = object({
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

export const FEATURE_REVISION = object({
  featureId: reference("Identifier"),
  revision: literal("0.1"),
});

export const CONTRACT_REVISION_RECORD = object({
  contractId: enumeration(
    "sytui.core",
    "events",
    "CellFrame",
    "TerminalTransaction",
    "accessibility",
    "scenarios",
    "traces",
  ),
  revision: enumeration("0.2", "0.3", "0.4", "0.5"),
  semanticHash: reference("Sha256"),
  schemaHash: reference("Sha256"),
  vectorSetDigest: reference("Sha256"),
});

export const COMPATIBILITY_AXES = object({
  package: literal("exact-semver-independent"),
  spec: literal("exact-v0"),
  adapter: literal("exact-v0"),
  feature: literal("required-refuses-optional-degrades"),
  profile: literal("exact-profile-id"),
  capability: literal("observed-route-evidence"),
});

export const CONTRACT_ARTIFACT_DIGESTS = object({
  canonicalValues: reference("Sha256"),
  compatibilityMatrix: reference("Sha256"),
  invalidFixtures: reference("Sha256"),
});

export const CONTRACT_MANIFEST = object({
  contractId: literal("sytui.core"),
  revision: literal("0.5"),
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

export const ROUTE_HOP = object({
  kind: enumeration("conpty", "screen", "ssh", "terminal", "tmux", "zellij"),
  name: string({ minLength: 1, maxLength: 128 }),
  version: nullable(string({ minLength: 1, maxLength: 128 })),
  configurationHash: nullable(reference("Sha256")),
});

export const ROUTE_EVIDENCE = object({
  routeId: reference("Identifier"),
  routeGeneration: reference("Uint64"),
  observedAt: reference("Uint64"),
  topology: array(reference("RouteHop"), { minItems: 1, maxItems: 32 }),
});

export const CAPABILITY_EVIDENCE = object({
  feature: reference("Identifier"),
  state: enumeration("disabled", "observed", "unknown", "unsupported"),
  source: enumeration("configuration", "environment", "probe", "route-observation", "user"),
  routeGeneration: reference("Uint64"),
  recognition: enumeration("confirmed", "unknown"),
  conflict: { type: "boolean" },
});

export const CAPABILITY_SNAPSHOT = object({
  routeGeneration: reference("Uint64"),
  evidence: array(reference("CapabilityEvidence"), { uniqueItems: true }),
});
