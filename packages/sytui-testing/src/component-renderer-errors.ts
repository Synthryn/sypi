import type {
  ComponentTestError,
  ComponentTestErrorCode,
  ComponentTestResult,
} from "./component-renderer-types.ts";

export class ComponentTestRendererException extends Error {
  readonly error: ComponentTestError;

  constructor(error: ComponentTestError) {
    super(error.received.join(", "));
    this.name = "ComponentTestRendererException";
    this.error = error;
  }
}

export class ComponentTestActionHandlerMissing extends Error {
  readonly commandId: string;

  constructor(commandId: string) {
    super(`no semantic action handler is registered for ${commandId}`);
    this.commandId = commandId;
    this.name = "ComponentTestActionHandlerMissing";
  }
}

export function missingActionHandler(commandId: string): ComponentTestActionHandlerMissing {
  return new ComponentTestActionHandlerMissing(commandId);
}

export function success<Value>(value: Value): ComponentTestResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: ComponentTestError): ComponentTestResult<Value> {
  return Object.freeze({ error, ok: false as const });
}

export function inputError(
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  code: ComponentTestErrorCode = "component-test-invalid-input",
): ComponentTestError {
  return errorRecord(code, operation, expected, received, remedy, null);
}

export function errorRecord(
  code: ComponentTestErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  cause: unknown,
): ComponentTestError {
  return Object.freeze({
    cause: causeMetadata(cause),
    code,
    expected: Object.freeze([...expected]),
    operation,
    received: Object.freeze([...received]),
    redacted: true as const,
    remedy,
  });
}

function causeMetadata(cause: unknown): ComponentTestError["cause"] {
  if (cause === null || cause === undefined) return null;
  if (cause instanceof Error) {
    return Object.freeze({
      kind: "error",
      message: cause.message,
      name: cause.name,
      redacted: true as const,
    });
  }
  return Object.freeze({
    kind: "unknown",
    message: null,
    name: typeof cause,
    redacted: true as const,
  });
}

export function causeCode(cause: unknown): string {
  if (cause instanceof Error) return cause.name;
  return typeof cause;
}
