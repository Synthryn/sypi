import { createHash } from "node:crypto";

import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  redactedCauseMetadata,
  type ContractResult,
} from "./errors.ts";
import { parseJsonStrict, serializeCanonicalJson, type JsonValue } from "./json.ts";
import type { ContractSchemaId } from "./schema-documents.ts";
import { validateContractValue } from "./validation.ts";

export interface CanonicalContractValue {
  readonly schemaId: ContractSchemaId;
  readonly canonicalJson: string;
  readonly sha256: string;
}

export function canonicalizeContractValue(
  schemaId: ContractSchemaId,
  value: unknown,
): ContractResult<CanonicalContractValue> {
  const validated = validateContractValue(schemaId, value);
  if (!validated.ok) return validated;
  return canonicalizeValidated(schemaId, validated.value);
}

export function canonicalizeContractJson(
  schemaId: ContractSchemaId,
  text: string,
): ContractResult<CanonicalContractValue> {
  const parsed = parseJsonStrict(text);
  if (!parsed.ok) return parsed;
  return canonicalizeContractValue(schemaId, parsed.value);
}

function canonicalizeValidated(
  schemaId: ContractSchemaId,
  value: JsonValue,
): ContractResult<CanonicalContractValue> {
  try {
    const canonicalJson = serializeCanonicalJson(value);
    const sha256 = createHash("sha256").update(canonicalJson, "utf8").digest("hex");
    return contractSuccess(
      Object.freeze({
        schemaId,
        canonicalJson,
        sha256,
      }),
    );
  } catch (cause: unknown) {
    return contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "value.canonicalize",
      expected: ["a validated RFC 8785 JSON value"],
      received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
      remedy: "validate the complete closed-schema value before canonicalization",
      context: contractErrorContext({
        contractId: schemaId,
        contractRevision: schemaRevision(schemaId),
        cause: redactedCauseMetadata(cause),
      }),
    });
  }
}

function schemaRevision(
  schemaId: ContractSchemaId,
): "0.2" | "0.3" | "0.4" | "0.5" | "0.6" | "0.7" | "0.8" {
  if (
    [
      "CapabilityRequest",
      "CompatibilityAxes",
      "ContractManifest",
      "ContractRevisionRecord",
      "ExtensionManifest",
      "FailureRecord",
      "FeatureRevision",
      "ResourceProfile",
      "SceneSnapshot",
      "TaskOutcome",
    ].some((coreId) => coreId === schemaId)
  ) {
    return "0.8";
  }
  if (
    schemaId === "SemanticSnapshot" ||
    schemaId === "AccessibilitySnapshot" ||
    schemaId === "BridgeAction"
  ) {
    return "0.4";
  }
  return "0.2";
}
