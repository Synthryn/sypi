import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
} from "./index.ts";
import { SytuiAppError } from "./errors.ts";

interface InternalTerminalError extends Error {
  readonly code: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

/** Convert host-only failures before they can enter a public app receipt. */
export function adaptPublicFailure(value: unknown): unknown {
  if (value instanceof SytuiAppError || isSytuiShape(value)) return value;
  if (isInternalTerminalError(value)) return adaptInternalTerminalError(value);
  if (value instanceof AggregateError) {
    const errors = value.errors.map((cause) => adaptPublicFailure(cause));
    if (errors.every((cause, index) => cause === value.errors[index])) return value;
    return new AggregateError(errors, "SyTUI operation failed");
  }
  return value;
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

function isInternalTerminalError(value: unknown): value is InternalTerminalError {
  if (!(value instanceof Error)) return false;
  if (value.name !== "TerminalAppError") return false;
  if (!isRecord(value)) return false;
  return (
    typeof value.code === "string" &&
    typeof value.expected === "string" &&
    typeof value.received === "string" &&
    typeof value.remedy === "string"
  );
}

function adaptInternalTerminalError(error: InternalTerminalError): SytuiAppError {
  const cause =
    "cause" in error && error.cause !== undefined
      ? error.cause
      : `expected ${error.expected}; received ${error.received}`;
  return new SytuiAppError({
    code: error.code,
    message: error.received,
    remedy: error.remedy,
    cause,
  });
}

function isSytuiShape(value: unknown): boolean {
  return isRecord(value) && value.redacted === true && typeof value.code === "string";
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
