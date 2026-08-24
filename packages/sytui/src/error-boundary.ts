import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
  SytuiCloseIssue,
  SytuiCloseStep,
  SytuiInteractionReceipt,
} from "./index.ts";
import { TerminalAppError } from "@sytui/host-node";
import { isOwnedSytuiAppError, SytuiAppError } from "./errors.ts";

const PUBLIC_FAILURE_CODE = "SYTUI_APP_FAILURE";
const PUBLIC_FAILURE_REMEDY = "review the application error and try again";
const PUBLIC_AGGREGATE_MESSAGE = "SyTUI operation failed";
const MAX_PUBLIC_AGGREGATE_ERRORS = 16;
const MAX_PUBLIC_ERROR_DEPTH = 8;
const MAX_PUBLIC_AGGREGATE_NODES = 128;

interface FailureTraversalState {
  readonly aggregates: WeakSet<object>;
  remainingAggregateNodes: number;
}

interface InternalTerminalError {
  readonly code: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

type PublicInputEvent = SytuiStepReceipt["input"]["events"][number];
type PublicInputKeyEvent = Extract<PublicInputEvent, { readonly type: "key" }>;
type PublicCommandInvocation = NonNullable<SytuiInteractionReceipt["command"]>;
type PublicKeyboardOutcome = NonNullable<SytuiInteractionReceipt["keyboard"]>;
type PublicPointerOutcome = NonNullable<SytuiInteractionReceipt["pointer"]>;
type PublicEventDispatchResult = NonNullable<PublicKeyboardOutcome["event"]>;
type PublicKeyStroke = NonNullable<PublicCommandInvocation["sequence"]>[number];

const TERMINAL_ERROR_SUMMARIES: Readonly<Record<string, Omit<InternalTerminalError, "code">>> =
  Object.freeze({
    SYTUI_APP_ENCODE_FAILURE: Object.freeze({
      expected: "a valid terminal transaction",
      received: "terminal transaction encoding failed",
      remedy: "repair the terminal app boundary and run it again",
    }),
    SYTUI_APP_ARTIFACT_FAILURE: Object.freeze({
      expected: "valid interaction artifacts",
      received: "terminal interaction artifacts rejected",
      remedy: "repair the rendered interaction artifacts and run it again",
    }),
    SYTUI_APP_INPUT_FAILURE: Object.freeze({
      expected: "a supported terminal input event",
      received: "terminal input dispatch failed",
      remedy: "send supported input and run it again",
    }),
    SYTUI_APP_INVALID_STATE: Object.freeze({
      expected: "a valid terminal app state",
      received: "terminal app state rejected the operation",
      remedy: "finish the current lifecycle and create a fresh app when required",
    }),
    SYTUI_APP_RENDER_FAILURE: Object.freeze({
      expected: "a valid rendered frame",
      received: "terminal app render failed",
      remedy: "repair the terminal app boundary and run it again",
    }),
    SYTUI_APP_WRITE_FAILURE: Object.freeze({
      expected: "a successful terminal write",
      received: "terminal app write failed",
      remedy: "repair terminal output and run it again",
    }),
  });

/** Convert host-only failures before they can enter a public app receipt. */
export function adaptPublicFailure(value: null): null;
export function adaptPublicFailure(value: unknown): SytuiAppError | AggregateError;
export function adaptPublicFailure(value: unknown): SytuiAppError | AggregateError | null {
  if (value === null) return null;
  try {
    return adaptFailure(
      value,
      { aggregates: new WeakSet<object>(), remainingAggregateNodes: MAX_PUBLIC_AGGREGATE_NODES },
      0,
    );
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
  state: FailureTraversalState,
  depth: number,
): SytuiAppError | AggregateError {
  const serialized = adaptSerializedPublicError(value);
  if (serialized !== null) return serialized;
  if (isAggregateError(value)) return adaptAggregateError(value, state, depth);
  const terminal = readInternalTerminalError(value);
  if (terminal !== null) return adaptInternalTerminalError(terminal);
  return adaptUnknownFailure(value);
}

function adaptAggregateError(
  error: AggregateError,
  state: FailureTraversalState,
  depth: number,
): AggregateError | SytuiAppError {
  if (
    depth >= MAX_PUBLIC_ERROR_DEPTH ||
    state.aggregates.has(error) ||
    state.remainingAggregateNodes <= 0
  ) {
    return new SytuiAppError({
      code: PUBLIC_FAILURE_CODE,
      message: "nested aggregate failure",
      remedy: PUBLIC_FAILURE_REMEDY,
    });
  }
  state.aggregates.add(error);
  state.remainingAggregateNodes -= 1;
  const members = readAggregateMembers(error);
  const adaptedMembers: (SytuiAppError | AggregateError)[] = [];
  for (const member of members.values) {
    adaptedMembers.push(adaptAggregateMember(member, state, depth + 1));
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
  state: FailureTraversalState,
  depth: number,
): SytuiAppError | AggregateError {
  try {
    return adaptFailure(value, state, depth);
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
    if (!isOwnedSytuiAppError(value) || !isRecord(value)) return null;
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
  if (!isTrustedTerminalAppError(value) || !isRecord(value)) return null;
  const code = readString(value, "code");
  if (code === null) return null;
  const summary = TERMINAL_ERROR_SUMMARIES[code];
  if (summary === undefined) return null;
  return { code, ...summary };
}

function adaptUnknownFailure(_value: unknown): SytuiAppError {
  return unknownPublicFailure();
}

function unknownPublicFailure(): SytuiAppError {
  return new SytuiAppError({
    code: PUBLIC_FAILURE_CODE,
    message: "unexpected application failure",
    remedy: PUBLIC_FAILURE_REMEDY,
  });
}

function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

function isTrustedTerminalAppError(value: unknown): value is TerminalAppError {
  if (!isError(value)) return false;
  try {
    return (
      value instanceof TerminalAppError &&
      value.constructor === TerminalAppError &&
      Object.getPrototypeOf(value) === TerminalAppError.prototype
    );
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
    close: adaptCloseReport(receipt.close),
    error: adaptPublicFailure(receipt.error),
    framesWritten: receipt.framesWritten,
    inputEvents: receipt.inputEvents,
    outcome: receipt.outcome,
    steps: receipt.steps,
  });
}

function adaptStepReceipt(receipt: SytuiStepReceipt): SytuiStepReceipt {
  return Object.freeze({
    input: Object.freeze({
      error: adaptPublicFailure(receipt.input.error),
      events: Object.freeze(receipt.input.events.map(adaptInputEvent)),
      outcome: receipt.input.outcome,
    }),
    output: receipt.output === null ? null : adaptWriteReceipt(receipt.output),
    events: Object.freeze(receipt.events.map(adaptInteractionReceipt)),
    outcome: receipt.outcome,
  });
}

function adaptCloseReport(report: SytuiCloseReport): SytuiCloseReport {
  return Object.freeze({
    issues: Object.freeze(report.issues.map(adaptCloseIssue)),
    steps: Object.freeze(report.steps.map(adaptCloseStep)),
    finishedAtMs: report.finishedAtMs,
    outcome: report.outcome,
    startedAtMs: report.startedAtMs,
  });
}

function adaptWriteReceipt(receipt: SytuiWriteReceipt): SytuiWriteReceipt {
  return Object.freeze({
    probeError: adaptPublicFailure(receipt.probeError),
    probeReadiness: receipt.probeReadiness,
  });
}

function adaptCloseIssue(issue: SytuiCloseIssue): SytuiCloseIssue {
  return Object.freeze({
    error: adaptPublicFailure(issue.error),
    outcome: issue.outcome,
    stage: issue.stage,
  });
}

function adaptCloseStep(step: SytuiCloseStep): SytuiCloseStep {
  return Object.freeze({ outcome: step.outcome, stage: step.stage });
}

function adaptInteractionReceipt(receipt: SytuiInteractionReceipt): SytuiInteractionReceipt {
  return Object.freeze({
    command: receipt.command === null ? null : adaptCommandInvocation(receipt.command),
    event: adaptInputEvent(receipt.event),
    handled: receipt.handled,
    keyboard: receipt.keyboard === null ? null : adaptKeyboardOutcome(receipt.keyboard),
    pointer: receipt.pointer === null ? null : adaptPointerOutcome(receipt.pointer),
    route: receipt.route,
    targetId: receipt.targetId,
    terminalFocused: receipt.terminalFocused,
    viewport:
      receipt.viewport === null
        ? null
        : Object.freeze({ columns: receipt.viewport.columns, rows: receipt.viewport.rows }),
  });
}

function adaptCommandInvocation(command: PublicCommandInvocation): PublicCommandInvocation {
  return Object.freeze({
    commandId: command.commandId,
    actionId: command.actionId,
    inputRoute: command.inputRoute,
    targetId: command.targetId,
    arguments: Object.freeze({ ...command.arguments }),
    ...(command.key === undefined ? {} : { key: command.key }),
    ...(command.modifiers === undefined
      ? {}
      : { modifiers: Object.freeze([...command.modifiers]) }),
    ...(command.sequence === undefined
      ? {}
      : { sequence: Object.freeze(command.sequence.map(adaptKeyStroke)) }),
    ...(command.gesture === undefined ? {} : { gesture: command.gesture }),
    ...(command.button === undefined ? {} : { button: command.button }),
  });
}

function adaptKeyStroke(stroke: PublicKeyStroke): PublicKeyStroke {
  return Object.freeze({
    key: stroke.key,
    ...(stroke.modifiers === undefined ? {} : { modifiers: Object.freeze([...stroke.modifiers]) }),
  });
}

function adaptKeyboardOutcome(outcome: PublicKeyboardOutcome): PublicKeyboardOutcome {
  return Object.freeze({
    targetId: outcome.targetId,
    command: outcome.command === null ? null : adaptCommandInvocation(outcome.command),
    event: outcome.event === null ? null : adaptEventDispatchResult(outcome.event),
    handled: outcome.handled,
  });
}

function adaptPointerOutcome(outcome: PublicPointerOutcome): PublicPointerOutcome {
  return Object.freeze({
    targetId: outcome.targetId,
    ownerId: outcome.ownerId,
    activated: outcome.activated,
    cancelled: outcome.cancelled,
    captured: outcome.captured,
    event: outcome.event === null ? null : adaptEventDispatchResult(outcome.event),
  });
}

function adaptEventDispatchResult(result: PublicEventDispatchResult): PublicEventDispatchResult {
  return Object.freeze({
    event: Object.freeze({
      kind: result.event.kind,
      targetId: result.event.targetId,
      currentTargetId: result.event.currentTargetId,
      phase: result.event.phase,
      defaultPrevented: result.event.defaultPrevented,
      propagationStopped: result.event.propagationStopped,
      immediatePropagationStopped: result.event.immediatePropagationStopped,
    }),
    path: Object.freeze([...result.path]),
  });
}

function adaptInputEvent(event: PublicInputEvent): PublicInputEvent {
  switch (event.type) {
    case "key":
      return adaptInputKeyEvent(event);
    case "text":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        text: event.text,
        ...(event.composition === undefined ? {} : { composition: event.composition }),
        ...(event.compositionCursor === undefined
          ? {}
          : { compositionCursor: event.compositionCursor }),
        ...(event.sourceKeyEvent === undefined
          ? {}
          : { sourceKeyEvent: adaptInputKeyEvent(event.sourceKeyEvent) }),
      });
    case "paste":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        text: event.text,
      });
    case "mouse":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        action: event.action,
        button: event.button,
        column: event.column,
        row: event.row,
        delta: event.delta,
        modifiers: Object.freeze([...event.modifiers]),
      });
    case "focus":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        focused: event.focused,
      });
    case "reply":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        kind: event.kind,
        command: event.command,
        payload: event.payload,
      });
    case "control":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        kind: event.kind,
        command: event.command,
        recognized: event.recognized,
      });
    case "resize":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        columns: event.columns,
        rows: event.rows,
      });
    case "signal":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        signal: event.signal,
      });
    case "eof":
      return Object.freeze({ routeGeneration: event.routeGeneration, type: event.type });
    case "error":
      return Object.freeze({
        routeGeneration: event.routeGeneration,
        type: event.type,
        code: event.code,
        class: event.class,
        terminalOutcome: event.terminalOutcome,
        retryability: event.retryability,
        expected: Object.freeze([...event.expected]),
        received: Object.freeze([...event.received]),
        remedy: event.remedy,
      });
  }
}

function adaptInputKeyEvent(event: PublicInputKeyEvent): PublicInputKeyEvent {
  return Object.freeze({
    routeGeneration: event.routeGeneration,
    type: event.type,
    key: event.key,
    modifiers: Object.freeze([...event.modifiers]),
    ...(event.eventType === undefined ? {} : { eventType: event.eventType }),
    ...(event.shiftedKey === undefined ? {} : { shiftedKey: event.shiftedKey }),
    ...(event.baseLayoutKey === undefined ? {} : { baseLayoutKey: event.baseLayoutKey }),
    ...(event.text === undefined ? {} : { text: event.text }),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
