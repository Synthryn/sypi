import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
} from "./index.ts";
import { isSytuiError, SytuiAppError } from "./errors.ts";

const PUBLIC_FAILURE_CODE = "SYTUI_APP_FAILURE";
const PUBLIC_FAILURE_REMEDY = "review the application error and try again";
const PUBLIC_AGGREGATE_MESSAGE = "SyTUI operation failed";
const MAX_PUBLIC_AGGREGATE_ERRORS = 16;
const MAX_PUBLIC_ERROR_DEPTH = 8;

interface InternalTerminalError {
  readonly code: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

/** Convert host-only failures before they can enter a public app receipt. */
export function adaptPublicFailure(value: null): null;
export function adaptPublicFailure(value: unknown): SytuiAppError | AggregateError;
export function adaptPublicFailure(value: unknown): SytuiAppError | AggregateError | null {
  if (value === null) return null;
  try {
    return adaptFailure(value, new WeakSet<object>(), 0);
  } catch {
    // A hostile error object can throw while exposing a getter or proxy trap.
    // Redaction must fail closed even when inspection itself fails.
    return unknownPublicFailure();
  }
}

/** Keep the public facade's asynchronous methods free of host error classes. */
export function adaptPublicPromise<Value>(operation: Promise<Value>): Promise<Value> {
  try {
    return operation.catch((cause: unknown) => {
      throw adaptThrownFailure(cause);
    });
  } catch (cause: unknown) {
    return Promise.reject(adaptThrownFailure(cause));
  }
}

function adaptPublicCall<Value>(operation: () => Promise<Value>): Promise<Value> {
  try {
    return adaptPublicPromise(operation());
  } catch (cause: unknown) {
    return Promise.reject(adaptThrownFailure(cause));
  }
}

function adaptPublicResult<Value, Result>(
  operation: () => Promise<Value>,
  adapt: (value: Value) => Result,
): Promise<Result> {
  return adaptPublicCall(operation).then((value) => {
    try {
      return adapt(value);
    } catch (cause: unknown) {
      throw adaptThrownFailure(cause);
    }
  });
}

function adaptThrownFailure(cause: unknown): SytuiAppError | AggregateError {
  const adapted = adaptPublicFailure(cause);
  return adapted ?? unknownPublicFailure();
}

/** Wrap one assembled app without exposing the host implementation classes. */
export function adaptPublicApp<State>(app: SytuiApp<State>): SytuiApp<State> {
  const interaction = {
    get artifacts(): SytuiApp<State>["interaction"]["artifacts"] {
      try {
        return app.interaction.artifacts;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get snapshot(): SytuiApp<State>["interaction"]["snapshot"] {
      try {
        return app.interaction.snapshot;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    dispatch: (event: Parameters<SytuiApp<State>["interaction"]["dispatch"]>[0]) => {
      try {
        return app.interaction.dispatch(event);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    dispatchAsync: (
      event: Parameters<SytuiApp<State>["interaction"]["dispatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchAsync"]>>> =>
      adaptPublicCall(() => app.interaction.dispatchAsync(event)),
    dispatchBatchAsync: (
      events: Parameters<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>>> =>
      adaptPublicCall(() => app.interaction.dispatchBatchAsync(events)),
  } satisfies SytuiApp<State>["interaction"];

  return Object.freeze({
    get snapshot(): SytuiApp<State>["snapshot"] {
      try {
        return app.snapshot;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    interaction,
    get styleEnvironment(): SytuiApp<State>["styleEnvironment"] {
      try {
        return app.styleEnvironment;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get lastError(): unknown {
      try {
        return adaptPublicFailure(app.lastError);
      } catch (cause: unknown) {
        return adaptThrownFailure(cause);
      }
    },
    start: (): ReturnType<SytuiApp<State>["start"]> => adaptPublicCall(() => app.start()),
    step: (): ReturnType<SytuiApp<State>["step"]> =>
      adaptPublicResult(() => app.step(), adaptStepReceipt),
    run: (): ReturnType<SytuiApp<State>["run"]> =>
      adaptPublicResult(() => app.run(), adaptRunReceipt),
    close: (): ReturnType<SytuiApp<State>["close"]> =>
      adaptPublicResult(() => app.close(), adaptCloseReport),
    invalidate: (): ReturnType<SytuiApp<State>["invalidate"]> =>
      adaptPublicResult(
        () => app.invalidate(),
        (receipt) => (receipt === null ? null : adaptWriteReceipt(receipt)),
      ),
    whenIdle: (): ReturnType<SytuiApp<State>["whenIdle"]> => adaptPublicCall(() => app.whenIdle()),
    dispose: (): ReturnType<SytuiApp<State>["dispose"]> =>
      adaptPublicResult(() => app.dispose(), adaptCloseReport),
  });
}

function adaptFailure(
  value: unknown,
  aggregates: WeakSet<object>,
  depth: number,
): SytuiAppError | AggregateError {
  const serialized = adaptSerializedPublicError(value);
  if (serialized !== null) return serialized;
  if (isAggregateError(value)) return adaptAggregateError(value, aggregates, depth);
  const terminal = readInternalTerminalError(value);
  if (terminal !== null) return adaptInternalTerminalError(terminal);
  return adaptUnknownFailure(value);
}

function adaptAggregateError(
  error: AggregateError,
  aggregates: WeakSet<object>,
  depth: number,
): AggregateError | SytuiAppError {
  if (depth >= MAX_PUBLIC_ERROR_DEPTH || aggregates.has(error)) {
    return new SytuiAppError({
      code: PUBLIC_FAILURE_CODE,
      message: "nested aggregate failure",
      remedy: PUBLIC_FAILURE_REMEDY,
    });
  }
  aggregates.add(error);
  const members = readAggregateMembers(error);
  const adaptedMembers: (SytuiAppError | AggregateError)[] = [];
  for (const member of members.values) {
    adaptedMembers.push(adaptAggregateMember(member, aggregates, depth + 1));
  }
  if (members.total > MAX_PUBLIC_AGGREGATE_ERRORS) {
    adaptedMembers.push(
      new SytuiAppError({
        code: PUBLIC_FAILURE_CODE,
        message: `additional aggregate failures omitted: ${members.total - MAX_PUBLIC_AGGREGATE_ERRORS}`,
        remedy: PUBLIC_FAILURE_REMEDY,
      }),
    );
  }
  const sanitized = new AggregateError(adaptedMembers, PUBLIC_AGGREGATE_MESSAGE);
  Object.defineProperty(sanitized, "errors", {
    configurable: false,
    enumerable: false,
    value: Object.freeze(adaptedMembers),
    writable: false,
  });
  return Object.freeze(sanitized);
}

function adaptAggregateMember(
  value: unknown,
  aggregates: WeakSet<object>,
  depth: number,
): SytuiAppError | AggregateError {
  try {
    return adaptFailure(value, aggregates, depth);
  } catch {
    // One hostile member must not discard the bounded, already-adapted
    // aggregate or expose the member's own diagnostic surface.
    return unknownPublicFailure();
  }
}

function adaptInternalTerminalError(error: InternalTerminalError): SytuiAppError {
  const cause = `expected ${error.expected}; received ${error.received}`;
  return new SytuiAppError({
    code: error.code,
    message: error.received,
    remedy: error.remedy,
    cause,
  });
}

function adaptSerializedPublicError(value: unknown): SytuiAppError | null {
  try {
    if (!isSytuiError(value) || !isRecord(value)) return null;
    const code = value.code;
    const message = value.message;
    const remedy = value.remedy;
    const cause = value.cause;
    return new SytuiAppError({
      code,
      message,
      remedy,
      ...(cause === undefined ? {} : { cause }),
    });
  } catch {
    return null;
  }
}

function readInternalTerminalError(value: unknown): InternalTerminalError | null {
  if (!isError(value) || !isRecord(value)) return null;
  const name = readString(value, "name");
  if (name !== "TerminalAppError") return null;
  const code = readString(value, "code");
  const expected = readString(value, "expected");
  const received = readString(value, "received");
  const remedy = readString(value, "remedy");
  if (code === null || expected === null || received === null || remedy === null) return null;
  return { code, expected, received, remedy };
}

function adaptUnknownFailure(value: unknown): SytuiAppError {
  const message = readFailureMessage(value);
  return new SytuiAppError({
    code: PUBLIC_FAILURE_CODE,
    message,
    remedy: PUBLIC_FAILURE_REMEDY,
    cause: message,
  });
}

function unknownPublicFailure(): SytuiAppError {
  return new SytuiAppError({
    code: PUBLIC_FAILURE_CODE,
    message: "unexpected application failure",
    remedy: PUBLIC_FAILURE_REMEDY,
  });
}

function readFailureMessage(value: unknown): string {
  if (isError(value)) {
    try {
      return typeof value.message === "string" ? value.message : "unexpected application failure";
    } catch {
      return "unexpected application failure";
    }
  }
  return "unexpected application failure";
}

function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

function isAggregateError(value: unknown): value is AggregateError {
  try {
    return value instanceof AggregateError;
  } catch {
    return false;
  }
}

function readAggregateMembers(
  value: AggregateError,
): Readonly<{ readonly values: readonly unknown[]; readonly total: number }> {
  try {
    const errors = value.errors;
    if (!Array.isArray(errors)) return { values: [], total: 0 };
    const length = errors.length;
    if (!Number.isSafeInteger(length) || length < 0) return { values: [], total: 0 };
    const values: unknown[] = [];
    const count = Math.min(length, MAX_PUBLIC_AGGREGATE_ERRORS);
    for (let index = 0; index < count; index += 1) {
      try {
        values.push(errors[index]);
      } catch {
        values.push(undefined);
      }
    }
    return Object.freeze({ values: Object.freeze(values), total: length });
  } catch {
    return { values: [], total: 0 };
  }
}

function readString(value: Record<string, unknown>, key: string): string | null {
  try {
    const field = value[key];
    return typeof field === "string" ? field : null;
  } catch {
    return null;
  }
}

function adaptRunReceipt(receipt: SytuiRunReceipt): SytuiRunReceipt {
  return Object.freeze({
    ...receipt,
    close: adaptCloseReport(receipt.close),
    error: adaptPublicFailure(receipt.error),
  });
}

function adaptStepReceipt(receipt: SytuiStepReceipt): SytuiStepReceipt {
  return Object.freeze({
    ...receipt,
    input: Object.freeze({
      ...receipt.input,
      error: adaptPublicFailure(receipt.input.error),
    }),
    output: receipt.output === null ? null : adaptWriteReceipt(receipt.output),
  });
}

function adaptCloseReport(report: SytuiCloseReport): SytuiCloseReport {
  return Object.freeze({
    ...report,
    issues: Object.freeze(
      report.issues.map((issue) =>
        Object.freeze({ ...issue, error: adaptPublicFailure(issue.error) }),
      ),
    ),
    steps: Object.freeze([...report.steps]),
  });
}

function adaptWriteReceipt(receipt: SytuiWriteReceipt): SytuiWriteReceipt {
  return Object.freeze({ ...receipt, probeError: adaptPublicFailure(receipt.probeError) });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
