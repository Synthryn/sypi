import {
  MAX_DIMENSION,
  array,
  document,
  enumeration,
  integer,
  literal,
  nullable,
  object,
  reference,
} from "./schema-builders.ts";
import {
  CAPABILITY_EVIDENCE,
  CAPABILITY_SNAPSHOT,
  COMMON_DEFINITIONS,
  ROUTE_EVIDENCE,
  ROUTE_HOP,
} from "./schema-shared.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";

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
