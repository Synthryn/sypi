export type ContractErrorCode =
  | "SYTUI_ADAPTER_REVISION_UNSUPPORTED"
  | "SYTUI_AXIS_LIMIT_EXCEEDED"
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
  | "schema.validate"
  | "value.canonicalize";

export interface ContractError {
  readonly code: ContractErrorCode;
  readonly class: ContractErrorClass;
  readonly operation: ContractOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "never";
  readonly terminalOutcome: "rejected" | "unavailable";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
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
  readonly retryability?: "after-correction" | "never";
  readonly terminalOutcome?: "rejected" | "unavailable";
}

export function contractFailure(input: FailureInput): ContractResult<never> {
  return Object.freeze({
    ok: false,
    error: Object.freeze({
      code: input.code,
      class: input.class,
      operation: input.operation,
      severity: "error",
      retryability: input.retryability ?? "after-correction",
      terminalOutcome: input.terminalOutcome ?? "rejected",
      expected: Object.freeze(input.expected.map(redactContractText)),
      received: Object.freeze(input.received.map(redactContractText)),
      remedy: redactContractText(input.remedy),
    }),
  });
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
  /\b(?:ghp|github_pat|pk|rk|sk)[-_][A-Za-z0-9_-]{4,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/giu;

function redactContractText(value: string): string {
  const redacted = value.replace(SECRET_TOKEN_PATTERN, "<redacted>");
  if (redacted.length <= MAX_CONTRACT_DIAGNOSTIC_LENGTH) return redacted;
  return `<string:${value.length}>`;
}
