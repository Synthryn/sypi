import {
  BASE64_PATTERN,
  MAX_DIMENSION,
  MAX_LIST,
  MAX_SAFE_CONTRACT_INTEGER,
  MAX_TEXT,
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
import {
  CAPABILITY_EVIDENCE,
  CAPABILITY_SNAPSHOT,
  COMMON_DEFINITIONS,
  RESOURCE_PROFILE,
  ROUTE_EVIDENCE,
  ROUTE_HOP,
} from "./schema-shared.ts";
import type { JsonSchemaDocument, JsonSchemaNode } from "./schema-types.ts";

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
