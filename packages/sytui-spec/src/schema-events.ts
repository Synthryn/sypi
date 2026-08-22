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
  string,
} from "./schema-builders.ts";
import { COMMON_DEFINITIONS, SEMANTIC_INPUT, SEMANTIC_STATE } from "./schema-shared.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";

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
    EventsIdentity: object({ contractId: literal("events"), revision: literal("0.3") }),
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
  "0.3",
);
