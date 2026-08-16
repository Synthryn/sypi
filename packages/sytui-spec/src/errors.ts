export type ContractErrorCode =
  | "SYTUI_ADAPTER_REVISION_UNSUPPORTED"
  | "SYTUI_AXIS_LIMIT_EXCEEDED"
  | "SYTUI_CONTRACT_REVISION_UNSUPPORTED"
  | "SYTUI_FEATURE_REVISION_UNSUPPORTED"
  | "SYTUI_HASH_MISMATCH"
  | "SYTUI_MANIFEST_MALFORMED"
  | "SYTUI_PACKAGE_VERSION_UNSUPPORTED"
  | "SYTUI_PROFILE_UNSUPPORTED"
  | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE"
  | "SYTUI_REVISION_MALFORMED"
  | "SYTUI_STALE_GENERATION"
  | "SYTUI_UNKNOWN_CRITICAL_FEATURE";

export type ContractErrorClass =
  | "contract-mismatch"
  | "invalid-input"
  | "resource-limit"
  | "stale-generation"
  | "unavailable-capability";

export type ContractOperation = "compatibility.negotiate" | "manifest.verify" | "revision.parse";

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
      expected: Object.freeze([...input.expected]),
      received: Object.freeze([...input.received]),
      remedy: input.remedy,
    }),
  });
}

export function contractSuccess<Value>(value: Value): ContractResult<Value> {
  return Object.freeze({ ok: true, value });
}

export function safeContractValue(value: unknown): string {
  if (typeof value === "string") {
    return /^[A-Za-z0-9@._:+/-]{1,128}$/.test(value) ? value : `<string:${value.length}>`;
  }
  if (value === null) return "null";
  if (Array.isArray(value)) return `<array:${value.length}>`;
  return `<${typeof value}>`;
}
