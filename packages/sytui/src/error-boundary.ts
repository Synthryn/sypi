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
  return adaptFailure(value, new WeakSet<object>(), 0);
}

/** Keep the public facade's asynchronous methods free of host error classes. */
export function adaptPublicPromise<Value>(operation: Promise<Value>): Promise<Value> {
  return operation.catch((cause: unknown) => {
    throw adaptPublicFailure(cause);
  });
}

/** Wrap one assembled app without exposing the host implementation classes. */
export function adaptPublicApp<State>(app: SytuiApp<State>): SytuiApp<State> {
  const interaction = {
    get artifacts(): SytuiApp<State>["interaction"]["artifacts"] {
      return app.interaction.artifacts;
    },
    get snapshot(): SytuiApp<State>["interaction"]["snapshot"] {
      return app.interaction.snapshot;
    },
    dispatch: (event: Parameters<SytuiApp<State>["interaction"]["dispatch"]>[0]) => {
      try {
        return app.interaction.dispatch(event);
      } catch (cause: unknown) {
        throw adaptPublicFailure(cause);
      }
    },
    dispatchAsync: (
      event: Parameters<SytuiApp<State>["interaction"]["dispatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchAsync"]>>> =>
      adaptPublicPromise(app.interaction.dispatchAsync(event)),
    dispatchBatchAsync: (
      events: Parameters<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>>> =>
      adaptPublicPromise(app.interaction.dispatchBatchAsync(events)),
  } satisfies SytuiApp<State>["interaction"];

  return Object.freeze({
    get snapshot(): SytuiApp<State>["snapshot"] {
      return app.snapshot;
    },
    interaction,
    styleEnvironment: app.styleEnvironment,
    get lastError(): unknown {
      return adaptPublicFailure(app.lastError);
    },
    start: (): ReturnType<SytuiApp<State>["start"]> => adaptPublicPromise(app.start()),
    step: (): ReturnType<SytuiApp<State>["step"]> =>
      adaptPublicPromise(app.step()).then(adaptStepReceipt),
    run: (): ReturnType<SytuiApp<State>["run"]> =>
      adaptPublicPromise(app.run()).then(adaptRunReceipt),
    close: (): ReturnType<SytuiApp<State>["close"]> =>
      adaptPublicPromise(app.close()).then(adaptCloseReport),
    invalidate: (): ReturnType<SytuiApp<State>["invalidate"]> =>
      adaptPublicPromise(app.invalidate()).then((receipt) =>
        receipt === null ? null : adaptWriteReceipt(receipt),
      ),
    whenIdle: (): ReturnType<SytuiApp<State>["whenIdle"]> => adaptPublicPromise(app.whenIdle()),
    dispose: (): ReturnType<SytuiApp<State>["dispose"]> =>
      adaptPublicPromise(app.dispose()).then(adaptCloseReport),
  });
}

function adaptFailure(
  value: unknown,
  aggregates: WeakSet<object>,
  depth: number,
): SytuiAppError | AggregateError {
  if (value instanceof SytuiAppError) return value;
  const serialized = adaptSerializedPublicError(value);
  if (serialized !== null) return serialized;
  if (value instanceof AggregateError) return adaptAggregateError(value, aggregates, depth);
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
  const boundedMembers = members.slice(0, MAX_PUBLIC_AGGREGATE_ERRORS);
  const adaptedMembers = boundedMembers.map((member) =>
    adaptFailure(member, aggregates, depth + 1),
  );
  if (members.length > MAX_PUBLIC_AGGREGATE_ERRORS) {
    adaptedMembers.push(
      new SytuiAppError({
        code: PUBLIC_FAILURE_CODE,
        message: `additional aggregate failures omitted: ${members.length - MAX_PUBLIC_AGGREGATE_ERRORS}`,
        remedy: PUBLIC_FAILURE_REMEDY,
      }),
    );
  }
  const sanitized = new AggregateError(Object.freeze(adaptedMembers), PUBLIC_AGGREGATE_MESSAGE);
  return Object.freeze(sanitized);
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
  if (value instanceof SytuiAppError) return value;
  try {
    if (!isSytuiError(value) || !isRecord(value)) return null;
    return new SytuiAppError({
      code: value.code,
      message: value.message,
      remedy: value.remedy,
      ...(value.cause === undefined ? {} : { cause: value.cause }),
    });
  } catch {
    return null;
  }
}

function readInternalTerminalError(value: unknown): InternalTerminalError | null {
  if (!(value instanceof Error) || !isRecord(value)) return null;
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

function readFailureMessage(value: unknown): string {
  if (value instanceof Error) {
    try {
      return typeof value.message === "string" ? value.message : "unexpected application failure";
    } catch {
      return "unexpected application failure";
    }
  }
  if (!isRecord(value)) return "unexpected application failure";
  return readString(value, "message") ?? "unexpected application failure";
}

function readAggregateMembers(value: AggregateError): readonly unknown[] {
  try {
    return Array.isArray(value.errors) ? value.errors : [];
  } catch {
    return [];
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
