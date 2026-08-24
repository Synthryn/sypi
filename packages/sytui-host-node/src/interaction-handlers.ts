import type { CommandInvocation, InteractionError, InteractionResult } from "@sytui/core";

const HANDLER_CAUSES = new WeakMap<InteractionError, unknown>();

type HandlerResult = boolean | void;
type InputHandlerOperation = "key" | "mouse" | "paste" | "text";
type SyncInputHandler<Event> = (event: Event) => HandlerResult;
type AsyncInputHandler<Event> = (event: Event) => HandlerResult | Promise<HandlerResult>;
type SyncCommandHandler = (invocation: CommandInvocation) => undefined;
type AsyncCommandHandler = (invocation: CommandInvocation) => undefined | Promise<void>;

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
): Promise<InteractionResult<boolean>> {
  if (handler === undefined) return success(false);
  try {
    const result = await handler(event);
    return success(result !== false);
  } catch (cause: unknown) {
    return failure(handlerError(operation, cause));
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
): Promise<InteractionResult<null>> {
  if (handler === undefined) return success(null);
  try {
    await handler(invocation);
    return success(null);
  } catch (cause: unknown) {
    return failure(handlerError("command", cause));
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
