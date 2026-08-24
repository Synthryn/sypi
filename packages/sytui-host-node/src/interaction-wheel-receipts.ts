import type { InteractionResult } from "@sytui/core";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import type { InputMouseEvent } from "./index.ts";
import {
  invokeInputAsync,
  invokeInputSync,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";
import { failure } from "./interaction-dispatch-support.ts";

export function repeatWheelReceipt(
  event: InputMouseEvent,
  first: InputInteractionReceipt,
  onMouse: ((event: InputMouseEvent) => boolean | void) | undefined,
  onMouseAsyncConfigured: boolean,
  receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
  ) => InteractionResult<InputInteractionReceipt>,
): InteractionResult<InputInteractionReceipt> {
  if (first.command !== null) return receipt(event, first.handled, first.targetId);
  const fallback = invokeInputSync("mouse", onMouse, event, onMouseAsyncConfigured);
  if (!fallback.ok) return failure(fallback.error);
  const handled = onMouse === undefined && !onMouseAsyncConfigured ? first.handled : fallback.value;
  return receipt(event, handled, first.targetId);
}

export async function repeatWheelReceiptAsync(
  event: InputMouseEvent,
  first: InputInteractionReceipt,
  onMouse: ((event: InputMouseEvent) => boolean | void) | undefined,
  onMouseAsync:
    | ((
        event: InputMouseEvent,
        context?: { readonly signal: AbortSignal },
      ) => boolean | void | Promise<boolean | void>)
    | undefined,
  lifecycle: InputInteractionLifecycle,
  receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
  ) => InteractionResult<InputInteractionReceipt>,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (first.command !== null) return receipt(event, first.handled, first.targetId);
  const fallback = await invokeInputAsync("mouse", onMouseAsync ?? onMouse, event, lifecycle);
  if (!fallback.ok) return failure(fallback.error);
  const handled =
    onMouse === undefined && onMouseAsync === undefined ? first.handled : fallback.value;
  return receipt(event, handled, first.targetId);
}
