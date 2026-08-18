import type {
  ScenarioRunnerError,
  ScenarioRunnerErrorClass,
  ScenarioRunnerErrorCode,
  ScenarioRunnerCause,
  ScenarioRunnerOperation,
  ScenarioRunnerResult,
} from "./types.ts";

const MAX_DIAGNOSTIC_LENGTH = 512;
const SECRET_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;

export interface ScenarioFailureContext {
  readonly operation?: ScenarioRunnerOperation;
  readonly contractId?: "scenarios" | "traces" | null;
  readonly contractRevision?: "0.2" | null;
  readonly instanceId?: string | null;
  readonly generation?: string | null;
  readonly correlationId?: string | null;
  readonly traceId?: string | null;
  readonly cause?: ScenarioRunnerCause | null;
}

export function scenarioFailure(
  code: ScenarioRunnerErrorCode,
  errorClass: ScenarioRunnerErrorClass,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  causeCode: string | null = null,
  context: ScenarioFailureContext = {},
): ScenarioRunnerResult<never> {
  const operation = context.operation ?? defaultOperation(code);
  const error: ScenarioRunnerError = Object.freeze({
    code,
    class: errorClass,
    operation,
    severity: "error",
    retryability: errorClass === "unavailable" ? "bounded" : "after-correction",
    terminalOutcome: errorClass === "unavailable" ? "unavailable" : "rejected",
    contractId: context.contractId ?? "scenarios",
    contractRevision: context.contractRevision ?? "0.2",
    instanceId: context.instanceId ?? null,
    generation: context.generation ?? null,
    correlationId: context.correlationId ?? null,
    traceId: context.traceId ?? null,
    cause: context.cause ?? null,
    redacted: true,
    expected: Object.freeze(expected.map(redactDiagnostic)),
    received: Object.freeze(received.map(redactDiagnostic)),
    remedy: redactDiagnostic(remedy),
    causeCode,
  });
  return Object.freeze({ ok: false, error });
}

export function scenarioSuccess<Value>(value: Value): ScenarioRunnerResult<Value> {
  return Object.freeze({ ok: true, value });
}

function defaultOperation(code: ScenarioRunnerErrorCode): ScenarioRunnerOperation {
  if (code === "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED") return "golden.update";
  if (code === "SYTUI_SCENARIO_MINIMIZATION_BUDGET") return "scenario.minimize";
  if (code === "SYTUI_DIAGNOSTIC_INVALID") return "diagnostics.doctor";
  if (
    code === "SYTUI_INSPECTOR_MALFORMED" ||
    code === "SYTUI_INSPECTOR_BACKPRESSURE" ||
    code === "SYTUI_INSPECTOR_DISCONNECTED" ||
    code === "SYTUI_INSPECTOR_FAILURE"
  ) {
    return "diagnostics.inspect";
  }
  if (
    code === "SYTUI_SCENARIO_ORDER_INVALID" ||
    code === "SYTUI_SCENARIO_UNAVAILABLE" ||
    code === "SYTUI_SCENARIO_UNSUPPORTED"
  ) {
    return "scenario.replay";
  }
  return "scenario.load";
}

function redactDiagnostic(value: string): string {
  let sanitized = "";
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    sanitized +=
      codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) ? "\uFFFD" : value.charAt(index);
  }
  if (SECRET_PATTERN.test(sanitized)) return "<redacted>";
  if (sanitized.length <= MAX_DIAGNOSTIC_LENGTH) return sanitized;
  return `<text:length=${value.length}>`;
}
