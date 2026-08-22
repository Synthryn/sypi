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
import { COMMON_DEFINITIONS, SEMANTIC_ROLE, SEMANTIC_STATE } from "./schema-shared.ts";
import type { JsonSchemaDocument } from "./schema-types.ts";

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
      revision: literal("0.3"),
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
  "0.3",
);
