import type { CommandInvocation, InteractionError, InteractionResult } from "@sytui/core";

const HANDLER_CAUSES = new WeakMap<InteractionError, unknown>();

/** Lifecycle context supplied to asynchronous interaction callbacks. */
export interface InputInteractionCallbackContext {
  readonly signal: AbortSignal;
}

/** Host-owned lifecycle bridge used to track callbacks during teardown. */
export interface InputInteractionLifecycle {
  readonly signal: AbortSignal;
  readonly beginCallback: () => () => void;
}

export type InputInteractionAsyncHandler<Event, Result = boolean | void> = (
  event: Event,
  context?: InputInteractionCallbackContext,
) => Result | Promise<Result>;

/**
 * Stop awaiting an application callback when its owning lifecycle closes.
 * The callback remains application-owned, so its promise is deliberately not
 * cancelled; attaching both settlement handlers keeps a later rejection from
 * becoming unhandled while the host reports the lifecycle cancellation.
 */
export function rejectInteractionOnAbort<Value>(
  operation: Promise<Value>,
  signal: AbortSignal,
  onAbort: () => unknown,
): Promise<Value> {
  return new Promise<Value>((resolve, reject) => {
    let settled = false;
    let cancellationTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      signal.removeEventListener("abort", abort);
      if (cancellationTimer !== undefined) clearTimeout(cancellationTimer);
    };
    const settle = (
      result: Readonly<
        | { readonly kind: "resolve"; readonly value: Value }
        | { readonly kind: "reject"; readonly value: unknown }
      >,
    ): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (result.kind === "resolve") resolve(result.value);
      else reject(result.value);
    };
    const abort = (): void => {
      signal.removeEventListener("abort", abort);
      cancellationTimer = setTimeout(() => {
        try {
          settle({ kind: "reject", value: onAbort() });
        } catch (cause: unknown) {
          settle({ kind: "reject", value: cause });
        }
      }, 0);
    };

    void operation.then(
      (value) => settle({ kind: "resolve", value }),
      (cause: unknown) => settle({ kind: "reject", value: cause }),
    );
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

type HandlerResult = boolean | void;
type InputHandlerOperation =
  | "composition"
  | "focus"
  | "key"
  | "mouse"
  | "paste"
  | "signal"
  | "text";
type SyncInputHandler<Event> = (event: Event) => HandlerResult;
type AsyncInputHandler<Event> = (
  event: Event,
  context?: InputInteractionCallbackContext,
) => HandlerResult | Promise<HandlerResult>;
type SyncCommandHandler = (invocation: CommandInvocation) => undefined;
type AsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: InputInteractionCallbackContext,
) => void | Promise<void>;

export function invokeInputSync<Event>(
  operation: InputHandlerOperation,
  handler: SyncInputHandler<Event> | undefined,
  event: Event,
  asyncHandlerConfigured = false,
): InteractionResult<boolean> {
  if (handler === undefined) {
    return asyncHandlerConfigured ? failure(asyncHandlerError(operation)) : success(false);
  }
  try {
    return success(handler(event) !== false);
  } catch (cause: unknown) {
    return failure(handlerError(operation, cause));
  }
}

export async function invokeInputAsync<Event>(
  operation: InputHandlerOperation,
  handler: AsyncInputHandler<Event> | undefined,
  event: Event,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<boolean>> {
  if (handler === undefined) return success(false);
  if (lifecycle?.signal.aborted) return success(false);
  const release = lifecycle?.beginCallback();
  try {
    const result = await handler(
      event,
      lifecycle === undefined ? undefined : { signal: lifecycle.signal },
    );
    return success(result !== false);
  } catch (cause: unknown) {
    return failure(handlerError(operation, cause));
  } finally {
    release?.();
  }
}

export function invokeCommandSync(
  handler: SyncCommandHandler | undefined,
  invocation: CommandInvocation,
  asyncHandlerConfigured = false,
): InteractionResult<null> {
  if (handler === undefined) {
    return asyncHandlerConfigured ? failure(asyncHandlerError("command")) : success(null);
  }
  try {
    handler(invocation);
    return success(null);
  } catch (cause: unknown) {
    return failure(handlerError("command", cause));
  }
}

export async function invokeCommandAsync(
  handler: AsyncCommandHandler | undefined,
  invocation: CommandInvocation,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<null>> {
  if (handler === undefined) return success(null);
  if (lifecycle?.signal.aborted) return success(null);
  const release = lifecycle?.beginCallback();
  try {
    await handler(invocation, lifecycle === undefined ? undefined : { signal: lifecycle.signal });
    return success(null);
  } catch (cause: unknown) {
    return failure(handlerError("command", cause));
  } finally {
    release?.();
  }
}

export function handlerError(operation: string, cause: unknown): InteractionError {
  const received =
    cause instanceof Error ? "handler threw an Error" : "handler threw an unknown value";
  const error = Object.freeze({
    code: "interaction-event-failed" as const,
    operation: `interaction.input.${operation}`,
    expected: Object.freeze([`a non-throwing ${operation} input handler`]),
    received: Object.freeze([received]),
    remedy: `repair the ${operation} input handler before dispatching input again`,
    severity: "error" as const,
    redacted: true as const,
  });
  HANDLER_CAUSES.set(error, cause);
  return error;
}

export function getInteractionHandlerCause(error: InteractionError): unknown {
  return HANDLER_CAUSES.get(error);
}

function asyncHandlerError(operation: string): InteractionError {
  return Object.freeze({
    code: "interaction-event-failed" as const,
    operation: `interaction.input.${operation}`,
    expected: Object.freeze([`a synchronous ${operation} input handler`]),
    received: Object.freeze([`an asynchronous ${operation} handler is configured`]),
    remedy: `dispatch the event with dispatchAsync or configure a synchronous ${operation} handler`,
    severity: "error" as const,
    redacted: true as const,
  });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
