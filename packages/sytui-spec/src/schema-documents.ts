import { deepFreeze } from "./schema-builders.ts";
import { ACCESSIBILITY_SCHEMA } from "./schema-accessibility.ts";
import { CELL_FRAME_SCHEMA } from "./schema-cell-frame.ts";
import { CORE_SCHEMA } from "./schema-core.ts";
import { EVENTS_SCHEMA } from "./schema-events.ts";
import { SCENARIOS_SCHEMA } from "./schema-scenarios.ts";
import { TERMINAL_TRANSACTION_SCHEMA } from "./schema-terminal.ts";
import { TRACES_SCHEMA } from "./schema-traces.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";

export type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";
export {
  ACCESSIBILITY_SCHEMA,
  CELL_FRAME_SCHEMA,
  CORE_SCHEMA,
  EVENTS_SCHEMA,
  SCENARIOS_SCHEMA,
  TERMINAL_TRANSACTION_SCHEMA,
  TRACES_SCHEMA,
};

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
