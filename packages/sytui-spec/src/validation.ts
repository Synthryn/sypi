import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "./errors.ts";
import { verifyManifest } from "./manifest.ts";
import { normalizeJsonValue, type JsonValue } from "./json.ts";
import {
  getContractSchemaDocument,
  getContractSchemaNode,
  type ContractSchemaId,
} from "./schema-documents.ts";
import { validateAccessibilitySnapshot } from "./validation-accessibility.ts";
import { validateScenario } from "./validation-scenarios.ts";
import { validateSchemaNode } from "./validation-schema.ts";
import { validateCellFrame, validateScene, validateSemanticSnapshot } from "./validation-scene.ts";
import {
  validateCapabilitySnapshot,
  validateModeLease,
  validateTerminalTransaction,
} from "./validation-terminal.ts";
import {
  validateBenchmarkResult,
  validateExtensionManifest,
  validateTraceGap,
  validateTraceRecord,
} from "./validation-traces.ts";
import { asJsonObject, stringField, type ValidationIssue } from "./validation-shared.ts";

/**
 * Validate one scene node without walking the enclosing scene graph.
 *
 * Renderers use this only after an immutable base scene has established the
 * graph invariants. Cross-node ownership and reference checks remain the
 * responsibility of the complete SceneSnapshot admission path.
 */
export function validateSceneNode(value: unknown): ContractResult<JsonValue> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const documentValue = getContractSchemaDocument("SceneSnapshot");
  const nodeSchema = documentValue.$defs.SceneNode;
  if (nodeSchema === undefined) {
    throw new Error("scene node schema definition is missing");
  }
  const schemaIssue = validateSchemaNode(nodeSchema, normalized.value, documentValue, "$", 0);
  if (schemaIssue !== null) {
    return contractFailure({
      code: schemaIssue.code,
      class:
        schemaIssue.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
      operation: "schema.validate",
      expected: [`SceneNode: ${schemaIssue.expected}`],
      received: [`<invalid-at:${schemaIssue.path}>`],
      remedy: schemaIssue.remedy,
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: "0.8",
      }),
    });
  }
  return contractSuccess(normalized.value);
}

export function validateContractValue(
  schemaId: ContractSchemaId,
  value: unknown,
): ContractResult<JsonValue> {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) return normalized;
  const documentValue = getContractSchemaDocument(schemaId);
  const schemaIssue = validateSchemaNode(
    getContractSchemaNode(schemaId),
    normalized.value,
    documentValue,
    "$",
    0,
  );
  if (schemaIssue !== null) return issueFailure(schemaId, normalized.value, schemaIssue);
  if (schemaId === "ContractManifest") {
    const verified = verifyManifest(normalized.value);
    if (!verified.ok) return Object.freeze({ ok: false, error: verified.error });
  }
  const crossIssue = validateCrossReferences(schemaId, normalized.value);
  if (crossIssue !== null) return issueFailure(schemaId, normalized.value, crossIssue);
  return contractSuccess(normalized.value);
}

function validateCrossReferences(
  schemaId: ContractSchemaId,
  value: JsonValue,
): ValidationIssue | null {
  switch (schemaId) {
    case "SceneSnapshot":
      return validateScene(value);
    case "SemanticSnapshot":
      return validateSemanticSnapshot(value);
    case "CellFrame":
      return validateCellFrame(value);
    case "TerminalTransaction":
      return validateTerminalTransaction(value);
    case "CapabilitySnapshot":
      return validateCapabilitySnapshot(value, null);
    case "ModeLease":
      return validateModeLease(value);
    case "AccessibilitySnapshot":
      return validateAccessibilitySnapshot(value);
    case "Scenario":
      return validateScenario(value);
    case "TraceRecord":
      return validateTraceRecord(value);
    case "BenchmarkResult":
      return validateBenchmarkResult(value);
    case "ExtensionManifest":
      return validateExtensionManifest(value);
    case "ContractManifest":
      return null;
    case "TraceGap":
      return validateTraceGap(value);
    case "BenchmarkEnvironment":
    case "BridgeAction":
    case "CapabilityRequest":
    case "CompatibilityAxes":
    case "ContractRevisionRecord":
    case "FailureRecord":
    case "FeatureRevision":
    case "ResourceProfile":
    case "RouteEvidence":
    case "TaskOutcome":
      return null;
  }
}

function issueFailure(
  schemaId: ContractSchemaId,
  candidate: JsonValue,
  value: ValidationIssue,
): ContractResult<never> {
  return contractFailure({
    code: value.code,
    class: value.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    operation: "schema.validate",
    expected: [`${schemaId}: ${value.expected}`],
    received: [`<invalid-at:${value.path}>`],
    remedy: value.remedy,
    context: validationContext(schemaId, candidate),
  });
}

function validationContext(schemaId: ContractSchemaId, candidate: JsonValue) {
  const value = asJsonObject(candidate);
  const generation = stringField(value, "sessionGeneration") ?? stringField(value, "generation");
  return contractErrorContext({
    contractId: schemaContractId(schemaId),
    contractRevision: schemaRevision(schemaId),
    generation,
    correlationId: stringField(value, "correlationId"),
    traceId: schemaId === "TraceRecord" ? stringField(value, "runId") : null,
    instanceId: stringField(value, "instanceId"),
  });
}

function schemaRevision(
  schemaId: ContractSchemaId,
): "0.2" | "0.3" | "0.4" | "0.5" | "0.6" | "0.7" | "0.8" {
  switch (schemaContractId(schemaId)) {
    case "sytui.core":
      return "0.8";
    case "events":
    case "accessibility":
      return "0.4";
    default:
      return "0.2";
  }
}

function schemaContractId(schemaId: ContractSchemaId): string {
  switch (schemaId) {
    case "AccessibilitySnapshot":
    case "BridgeAction":
      return "accessibility";
    case "CellFrame":
      return "CellFrame";
    case "SemanticSnapshot":
      return "events";
    case "Scenario":
      return "scenarios";
    case "CapabilitySnapshot":
    case "ModeLease":
    case "RouteEvidence":
    case "TerminalTransaction":
      return "TerminalTransaction";
    case "BenchmarkEnvironment":
    case "BenchmarkResult":
    case "TraceGap":
    case "TraceRecord":
      return "traces";
    case "CapabilityRequest":
    case "CompatibilityAxes":
    case "ContractManifest":
    case "ContractRevisionRecord":
    case "ExtensionManifest":
    case "FailureRecord":
    case "FeatureRevision":
    case "ResourceProfile":
    case "SceneSnapshot":
    case "TaskOutcome":
      return "sytui.core";
  }
}
