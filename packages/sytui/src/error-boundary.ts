import type { SytuiApp } from "./index.ts";
import { adaptInteractionArtifacts } from "./artifact-boundary.ts";
import { isOwnedTerminalAppError, type TerminalAppError } from "@sytui/host-node";
import { isOwnedSytuiAppError, SytuiAppError } from "./errors.ts";
import {
  adaptAppSnapshot,
  adaptCloseReport,
  adaptInteractionDispatchResult,
  adaptInteractionSnapshot,
  adaptPublicArray,
  adaptRunReceipt,
  adaptStepReceipt,
  adaptWriteReceipt,
} from "./receipt-boundary.ts";

const PUBLIC_FAILURE_CODE = "SYTUI_APP_FAILURE";
const PUBLIC_FAILURE_REMEDY = "review the application error and try again";
const PUBLIC_AGGREGATE_MESSAGE = "SyTUI operation failed";
const MAX_PUBLIC_AGGREGATE_ERRORS = 16;
const MAX_PUBLIC_ERROR_DEPTH = 8;
const MAX_PUBLIC_AGGREGATE_NODES = 128;
const PUBLIC_AGGREGATE_OMISSION_MESSAGE = "additional aggregate failures omitted";
const SOURCE_CLEANUP_FAILURE_MESSAGES = new Set<string>([
  "SyTUI input attachment cleanup failed",
  "SyTUI source cleanup failed",
]);

interface FailureTraversalState {
  readonly aggregates: WeakSet<object>;
  /** One currency shared by aggregate nodes and their members. */
  remainingAggregateBudget: number;
  omitted: boolean;
  omittedMembers: number;
}

interface InternalTerminalError {
  readonly code: string;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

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
  const state: FailureTraversalState = {
    aggregates: new WeakSet<object>(),
    remainingAggregateBudget: MAX_PUBLIC_AGGREGATE_NODES,
    omitted: false,
    omittedMembers: 0,
  };
  try {
    const adapted = adaptFailure(value, state, 0);
    return state.omitted && isAggregateError(adapted)
      ? appendAggregateOmission(adapted, state.omittedMembers)
      : adapted;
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

function adaptPublicCall<Value>(
  operation: () => Promise<Value>,
  adaptRejection: (cause: unknown) => SytuiAppError | AggregateError = adaptThrownFailure,
): Promise<Value> {
  try {
    return operation().catch((cause: unknown) => {
      throw adaptRejection(cause);
    });
  } catch (cause: unknown) {
    return Promise.reject(adaptRejection(cause));
  }
}

function adaptPublicResult<Value, Result>(
  operation: () => Promise<Value>,
  adapt: (value: Value) => Result,
  adaptRejection: (cause: unknown) => SytuiAppError | AggregateError = adaptThrownFailure,
): Promise<Result> {
  return adaptPublicCall(operation, adaptRejection).then((value) => {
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

function adaptLifecycleFailure(cause: unknown): SytuiAppError | AggregateError {
  return adaptThrownFailure(unwrapSingleSourceCleanup(cause));
}

function unwrapSingleSourceCleanup(value: unknown): unknown {
  if (!isAggregateError(value)) return value;
  try {
    if (!SOURCE_CLEANUP_FAILURE_MESSAGES.has(value.message) || value.errors.length !== 1) {
      return value;
    }
    return value.errors[0];
  } catch {
    return value;
  }
}

/** Wrap one assembled app without exposing the host implementation classes. */
export function adaptPublicApp<State>(app: SytuiApp<State>): SytuiApp<State> {
  const artifactCache = new WeakMap<object, SytuiApp<State>["interaction"]["artifacts"]>();
  const interaction = Object.freeze({
    get artifacts(): SytuiApp<State>["interaction"]["artifacts"] {
      try {
        const artifacts = app.interaction.artifacts;
        if (artifacts === null) return null;
        const cached = artifactCache.get(artifacts);
        if (cached !== undefined) return cached;
        const detached = adaptInteractionArtifacts(artifacts);
        artifactCache.set(artifacts, detached);
        return detached;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get snapshot(): SytuiApp<State>["interaction"]["snapshot"] {
      try {
        return adaptInteractionSnapshot(app.interaction.snapshot);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    dispatch: (event: Parameters<SytuiApp<State>["interaction"]["dispatch"]>[0]) => {
      try {
        return adaptInteractionDispatchResult(app.interaction.dispatch(event));
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    dispatchAsync: (
      event: Parameters<SytuiApp<State>["interaction"]["dispatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchAsync"]>>> =>
      adaptPublicResult(() => app.interaction.dispatchAsync(event), adaptInteractionDispatchResult),
    dispatchBatchAsync: (
      events: Parameters<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>[0],
    ): Promise<Awaited<ReturnType<SytuiApp<State>["interaction"]["dispatchBatchAsync"]>>> =>
      adaptPublicResult(
        () => app.interaction.dispatchBatchAsync(events),
        (results) => adaptPublicArray(results, adaptInteractionDispatchResult, "dispatch results"),
      ),
  } satisfies SytuiApp<State>["interaction"]);

  return Object.freeze({
    get snapshot(): SytuiApp<State>["snapshot"] {
      try {
        return adaptAppSnapshot(app.snapshot);
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    interaction,
    get keymap(): SytuiApp<State>["keymap"] {
      return app.keymap;
    },
    get styleEnvironment(): SytuiApp<State>["styleEnvironment"] {
      try {
        return app.styleEnvironment;
      } catch (cause: unknown) {
        throw adaptThrownFailure(cause);
      }
    },
    get lastError(): unknown {
      try {
        const failure = app.lastError;
        return failure === null ? null : adaptLifecycleFailure(failure);
      } catch (cause: unknown) {
        return adaptThrownFailure(cause);
      }
    },
    start: (): ReturnType<SytuiApp<State>["start"]> =>
      adaptPublicResult(() => app.start(), adaptAppSnapshot),
    step: (): ReturnType<SytuiApp<State>["step"]> =>
      adaptPublicResult(() => app.step(), adaptStepReceipt),
    run: (): ReturnType<SytuiApp<State>["run"]> =>
      adaptPublicResult(() => app.run(), adaptRunReceipt, adaptLifecycleFailure),
    close: (): ReturnType<SytuiApp<State>["close"]> =>
      adaptPublicResult(() => app.close(), adaptCloseReport, adaptLifecycleFailure),
    invalidate: (): ReturnType<SytuiApp<State>["invalidate"]> =>
      adaptPublicResult(
        () => app.invalidate(),
        (receipt) => (receipt === null ? null : adaptWriteReceipt(receipt)),
      ),
    whenIdle: (): ReturnType<SytuiApp<State>["whenIdle"]> => adaptPublicCall(() => app.whenIdle()),
    dispose: (): ReturnType<SytuiApp<State>["dispose"]> =>
      adaptPublicResult(() => app.dispose(), adaptCloseReport, adaptLifecycleFailure),
  });
}

function adaptFailure(
  value: unknown,
  state: FailureTraversalState,
  depth: number,
): SytuiAppError | AggregateError | null {
  if (!consumeAggregateBudget(state)) return null;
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
): AggregateError | SytuiAppError | null {
  if (depth >= MAX_PUBLIC_ERROR_DEPTH || state.aggregates.has(error)) {
    state.omitted = true;
    return new SytuiAppError({
      code: PUBLIC_FAILURE_CODE,
      message: "nested aggregate failure",
      remedy: PUBLIC_FAILURE_REMEDY,
    });
  }
  state.aggregates.add(error);
  const members = readAggregateMembers(error, state.remainingAggregateBudget);
  const adaptedMembers: (SytuiAppError | AggregateError)[] = [];
  let processedMembers = 0;
  for (const member of members.values) {
    if (state.remainingAggregateBudget <= 0) {
      state.omitted = true;
      break;
    }
    processedMembers += 1;
    const adapted = adaptAggregateMember(member, state, depth + 1);
    if (adapted !== null) adaptedMembers.push(adapted);
  }
  if (!members.valid) state.omitted = true;
  if (members.total > processedMembers) {
    state.omitted = true;
    state.omittedMembers += members.total - processedMembers;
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
): SytuiAppError | AggregateError | null {
  try {
    return adaptFailure(value, state, depth);
  } catch {
    // One hostile member must not discard the bounded, already-adapted
    // aggregate or expose the member's own diagnostic surface.
    state.omitted = true;
    return null;
  }
}

function consumeAggregateBudget(state: FailureTraversalState): boolean {
  if (state.remainingAggregateBudget <= 0) {
    state.omitted = true;
    return false;
  }
  state.remainingAggregateBudget -= 1;
  return true;
}

function appendAggregateOmission(error: AggregateError, omittedMembers: number): AggregateError {
  const members: (SytuiAppError | AggregateError)[] = [];
  for (const member of error.errors) {
    if (isOwnedSytuiAppError(member) || isAggregateError(member)) members.push(member);
  }
  members.push(
    new SytuiAppError({
      code: PUBLIC_FAILURE_CODE,
      message:
        omittedMembers > 0
          ? `${PUBLIC_AGGREGATE_OMISSION_MESSAGE}: ${omittedMembers}`
          : PUBLIC_AGGREGATE_OMISSION_MESSAGE,
      remedy: PUBLIC_FAILURE_REMEDY,
    }),
  );
  const sanitized = new AggregateError(members, PUBLIC_AGGREGATE_MESSAGE);
  Object.defineProperty(sanitized, "errors", {
    configurable: false,
    enumerable: false,
    value: Object.freeze(members),
    writable: false,
  });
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
  const code = readOwnString(value, "code");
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

function isTrustedTerminalAppError(value: unknown): value is TerminalAppError {
  try {
    // Prototype and own-field checks are forgeable. The host owns this
    // module-private WeakSet and records errors at construction time, so a
    // caller cannot promote a structural lookalike into a trusted summary.
    return isOwnedTerminalAppError(value);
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
  remainingBudget: number,
): Readonly<{
  readonly values: readonly unknown[];
  readonly total: number;
  readonly valid: boolean;
}> {
  try {
    const errors = value.errors;
    if (!Array.isArray(errors)) return { values: [], total: 0, valid: false };
    const length = errors.length;
    if (!Number.isSafeInteger(length) || length < 0) return { values: [], total: 0, valid: false };
    const values: unknown[] = [];
    const count = Math.min(length, MAX_PUBLIC_AGGREGATE_ERRORS, remainingBudget);
    for (let index = 0; index < count; index += 1) {
      try {
        values.push(errors[index]);
      } catch {
        return { values: Object.freeze(values), total: length, valid: false };
      }
    }
    return Object.freeze({ values: Object.freeze(values), total: length, valid: true });
  } catch {
    return { values: [], total: 0, valid: false };
  }
}

function readOwnString(value: Record<string, unknown>, key: string): string | null {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) return null;
    return typeof descriptor.value === "string" ? descriptor.value : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
