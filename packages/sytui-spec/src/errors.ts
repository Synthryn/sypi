import { types } from "node:util";

export type ContractErrorCode =
  | "SYTUI_ADAPTER_REVISION_UNSUPPORTED"
  | "SYTUI_AXIS_LIMIT_EXCEEDED"
  | "SYTUI_BASE_REVISION_MISMATCH"
  | "SYTUI_BOUNDARY_CYCLE"
  | "SYTUI_BOUNDARY_DUPLICATE_KEY"
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_JSON"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER"
  | "SYTUI_CROSS_REFERENCE_INVALID"
  | "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
  | "SYTUI_FEATURE_REVISION_UNSUPPORTED"
  | "SYTUI_GRAPH_CYCLE"
  | "SYTUI_HASH_MISMATCH"
  | "SYTUI_ID_OUT_OF_RANGE"
  | "SYTUI_MANIFEST_MALFORMED"
  | "SYTUI_NEGOTIATION_MALFORMED"
  | "SYTUI_PACKAGE_VERSION_UNSUPPORTED"
  | "SYTUI_PROFILE_UNSUPPORTED"
  | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE"
  | "SYTUI_REVISION_MALFORMED"
  | "SYTUI_SCHEMA_VALIDATION_FAILED"
  | "SYTUI_STALE_GENERATION"
  | "SYTUI_UNKNOWN_CRITICAL_FEATURE";

export type ContractErrorClass =
  | "contract-mismatch"
  | "invalid-input"
  | "resource-limit"
  | "stale-generation"
  | "unavailable-capability";

export type ContractOperation =
  | "boundary.parse"
  | "compatibility.negotiate"
  | "manifest.verify"
  | "revision.parse"
  | "scene.admit"
  | "schema.validate"
  | "value.canonicalize";

export interface ContractError {
  readonly code: ContractErrorCode;
  readonly class: ContractErrorClass;
  readonly operation: ContractOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "never";
  readonly terminalOutcome: "rejected" | "unavailable";
  readonly contractId: string | null;
  readonly contractRevision: string | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ContractCauseMetadata | null;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export interface ContractCauseMetadata {
  readonly kind: "error" | "unknown";
  readonly name: "Error" | "unknown";
  readonly messageLength: number | null;
  readonly redacted: true;
}

export interface ContractErrorContext {
  readonly contractId: string | null;
  readonly contractRevision: string | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ContractCauseMetadata | null;
}

export type ContractResult<Value> =
  | Readonly<{ ok: true; value: Value }>
  | Readonly<{ ok: false; error: ContractError }>;

interface FailureInput {
  readonly code: ContractErrorCode;
  readonly class: ContractErrorClass;
  readonly operation: ContractOperation;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly context: ContractErrorContext;
  readonly retryability?: "after-correction" | "never";
  readonly terminalOutcome?: "rejected" | "unavailable";
}

export function contractFailure(input: FailureInput): ContractResult<never> {
  const context = freezeContractContext(input.context);
  return Object.freeze({
    ok: false,
    error: Object.freeze({
      code: input.code,
      class: input.class,
      operation: input.operation,
      severity: "error",
      retryability: input.retryability ?? "after-correction",
      terminalOutcome: input.terminalOutcome ?? "rejected",
      contractId: context.contractId,
      contractRevision: context.contractRevision,
      instanceId: context.instanceId,
      generation: context.generation,
      correlationId: context.correlationId,
      traceId: context.traceId,
      cause: context.cause,
      expected: Object.freeze(input.expected.map(redactContractText)),
      received: Object.freeze(input.received.map(redactContractText)),
      remedy: redactContractText(input.remedy),
    }),
  });
}

export function contractErrorContext(
  input: Partial<Omit<ContractErrorContext, "cause">> &
    Readonly<{ readonly cause?: ContractCauseMetadata | null }> = {},
): ContractErrorContext {
  return freezeContractContext({
    contractId: input.contractId ?? null,
    contractRevision: input.contractRevision ?? null,
    instanceId: input.instanceId ?? null,
    generation: input.generation ?? null,
    correlationId: input.correlationId ?? null,
    traceId: input.traceId ?? null,
    cause: input.cause ?? null,
  });
}

export function redactedCauseMetadata(cause: unknown): ContractCauseMetadata {
  if (!types.isNativeError(cause)) {
    return Object.freeze({ kind: "unknown", name: "unknown", messageLength: null, redacted: true });
  }
  const descriptor = Object.getOwnPropertyDescriptor(cause, "message");
  const messageLength =
    descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "string"
      ? descriptor.value.length
      : null;
  return Object.freeze({ kind: "error", name: "Error", messageLength, redacted: true });
}

export function contractSuccess<Value>(value: Value): ContractResult<Value> {
  return Object.freeze({ ok: true, value });
}

export function safeContractValue(value: unknown): string {
  if (typeof value === "string") {
    const redacted = redactContractText(value);
    if (redacted !== value) return redacted;
    return /^[A-Za-z0-9@._:+/-]{1,128}$/.test(value) ? value : `<string:${value.length}>`;
  }
  if (value === null) return "null";
  if (Array.isArray(value)) return `<array:${value.length}>`;
  return `<${typeof value}>`;
}

const MAX_CONTRACT_DIAGNOSTIC_LENGTH = 512;
const SECRET_TOKEN_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;

function redactContractText(value: string): string {
  const sanitized = replaceTerminalControls(value);
  if (SECRET_TOKEN_PATTERN.test(sanitized)) return "<redacted>";
  if (sanitized.length <= MAX_CONTRACT_DIAGNOSTIC_LENGTH) return sanitized;
  return `<text:length=${value.length}>`;
}

function replaceTerminalControls(value: string): string {
  let output = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    output +=
      codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) ? "\uFFFD" : value.charAt(index);
  }
  return output;
}

function freezeContractContext(input: ContractErrorContext): ContractErrorContext {
  return Object.freeze({
    contractId: sanitizeContextValue(input.contractId),
    contractRevision: sanitizeContextValue(input.contractRevision),
    instanceId: sanitizeContextValue(input.instanceId),
    generation: sanitizeContextValue(input.generation),
    correlationId: sanitizeContextValue(input.correlationId),
    traceId: sanitizeContextValue(input.traceId),
    cause:
      input.cause === null
        ? null
        : Object.freeze({
            kind: input.cause.kind === "error" ? "error" : "unknown",
            name: input.cause.name === "Error" ? "Error" : "unknown",
            messageLength:
              typeof input.cause.messageLength === "number" &&
              Number.isSafeInteger(input.cause.messageLength) &&
              input.cause.messageLength >= 0
                ? input.cause.messageLength
                : null,
            redacted: true,
          }),
  });
}

function sanitizeContextValue(value: string | null): string | null {
  return value === null ? null : redactContractText(value);
}
