import type { CommandInvocation, InteractionError, InteractionResult } from "@sytui/core";

type HandlerResult = boolean | void;
type InputHandlerOperation = "key" | "paste" | "text";
type InputHandler<Event> = (event: Event) => HandlerResult | Promise<HandlerResult>;

export function invokeInputSync<Event>(
  operation: InputHandlerOperation,
  handler: InputHandler<Event> | undefined,
  event: Event,
): InteractionResult<boolean> {
  if (handler === undefined) return success(false);
  try {
    const result = handler(event);
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch(() => undefined);
      return failure(handlerError(operation, result));
    }
    return success(result !== false);
  } catch (cause: unknown) {
    return failure(handlerError(operation, cause));
  }
}

export async function invokeInputAsync<Event>(
  operation: InputHandlerOperation,
  handler: InputHandler<Event> | undefined,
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
  handler: ((invocation: CommandInvocation) => void | Promise<void>) | undefined,
  invocation: CommandInvocation,
): InteractionResult<null> {
  if (handler === undefined) return success(null);
  try {
    const result = handler(invocation);
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch(() => undefined);
      return failure(handlerError("command", result));
    }
    return success(null);
  } catch (cause: unknown) {
    return failure(handlerError("command", cause));
  }
}

export async function invokeCommandAsync(
  handler: ((invocation: CommandInvocation) => void | Promise<void>) | undefined,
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
  return Object.freeze({
    code: "interaction-event-failed" as const,
    operation: `interaction.input.${operation}`,
    expected: Object.freeze([`a non-throwing ${operation} input handler`]),
    received: Object.freeze([received]),
    remedy: `repair the ${operation} input handler before dispatching input again`,
    severity: "error" as const,
    redacted: true as const,
  });
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { readonly then?: unknown };
  return typeof candidate.then === "function";
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
