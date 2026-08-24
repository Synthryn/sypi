import {
  type FocusManager,
  type InteractionResult,
  type KeyboardRouter,
  type KeyboardOutcome,
  type PointerOutcome,
} from "@sytui/core";
import type { InputInteractionReceipt, InputInteractionRoute } from "./interaction-host.ts";
import type { InputParserEvent } from "./input-parser-types.ts";
import type { InputKeyEvent, InputPasteEvent, InputTextEvent } from "./index.ts";
import { createCommandContext } from "./interaction-dispatch-support.ts";
import {
  dispatchKeyboardWithBaseLayout,
  isSinglePrintable,
  keyboardInput,
  printableKeyEvent,
} from "./interaction-event-normalization.ts";
import {
  invokeInputAsync,
  invokeInputSync,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";

type TextHandler = (event: InputTextEvent) => boolean | void;
type AsyncTextHandler = (
  event: InputTextEvent,
  context?: { readonly signal: AbortSignal },
) => boolean | void | Promise<boolean | void>;
type PasteHandler = (event: InputPasteEvent) => boolean | void;
type AsyncPasteHandler = (
  event: InputPasteEvent,
  context?: { readonly signal: AbortSignal },
) => boolean | void | Promise<boolean | void>;
type TextReceipt<Value> = (
  event: InputKeyEvent,
  route: "text",
  handled: boolean,
  targetId: bigint | null,
  command: null,
  keyboard: KeyboardOutcome,
) => InteractionResult<Value>;
type PasteReceipt<Value> = (
  event: InputPasteEvent,
  route: "paste",
  handled: boolean,
  targetId: bigint | null,
  command: null,
  keyboard: null,
) => InteractionResult<Value>;
type InteractionReceipt<Value> = (
  event: InputParserEvent,
  route: InputInteractionRoute,
  handled: boolean,
  targetId: bigint | null,
  command: null,
  keyboard: KeyboardOutcome | null,
  pointer?: PointerOutcome | null,
) => InteractionResult<Value>;

export function dispatchKeyboardEvent(
  keyboard: KeyboardRouter,
  focus: FocusManager,
  event: InputKeyEvent,
): InteractionResult<KeyboardOutcome> {
  return dispatchKeyboardWithBaseLayout(
    event,
    (key) =>
      keyboard.dispatch(
        keyboardInput(key, event.modifiers),
        createCommandContext(focus, "keyboard"),
      ),
    (value) => value.command !== null,
  );
}

export function isKeyRelease(event: InputKeyEvent): boolean {
  return event.eventType === "release";
}

export function dispatchKeyText(
  event: InputKeyEvent,
  focusedTextInput: boolean,
  onText: TextHandler | undefined,
  asyncHandlerConfigured: boolean,
): InteractionResult<boolean> | null {
  if (!focusedTextInput || event.text === undefined) return null;
  return invokeInputSync("text", onText, associatedTextEvent(event), asyncHandlerConfigured);
}

export async function dispatchKeyTextAsync(
  event: InputKeyEvent,
  focusedTextInput: boolean,
  onText: AsyncTextHandler | undefined,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<boolean> | null> {
  if (!focusedTextInput || event.text === undefined) return null;
  return invokeInputAsync("text", onText, associatedTextEvent(event), lifecycle);
}

export function dispatchPaste(
  event: InputPasteEvent,
  onPaste: PasteHandler | undefined,
  asyncHandlerConfigured: boolean,
): InteractionResult<boolean> {
  return invokeInputSync("paste", onPaste, event, asyncHandlerConfigured);
}

export async function dispatchPasteAsync(
  event: InputPasteEvent,
  onPaste: AsyncPasteHandler | undefined,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<boolean>> {
  return invokeInputAsync("paste", onPaste, event, lifecycle);
}

export function pasteReceipt<Value>(
  event: InputPasteEvent,
  handled: boolean,
  targetId: bigint | null,
  receipt: PasteReceipt<Value>,
): InteractionResult<Value> {
  return receipt(event, "paste", handled, targetId, null, null);
}

export function keyTextReceipt<Value>(
  event: InputKeyEvent,
  keyboard: KeyboardOutcome,
  handled: boolean,
  targetId: bigint | null,
  receipt: TextReceipt<Value>,
): InteractionResult<Value> {
  return receipt(event, "text", handled, targetId, null, keyboard);
}

export function dispatchTextEvent(
  event: InputTextEvent,
  focusedTextInput: boolean,
  dispatchKey: (event: InputKeyEvent) => InteractionResult<InputInteractionReceipt>,
  onText: TextHandler | undefined,
  asyncHandlerConfigured: boolean,
  focusedNodeId: bigint | null,
  receipt: InteractionReceipt<InputInteractionReceipt>,
): InteractionResult<InputInteractionReceipt> {
  if (!focusedTextInput && event.composition === undefined && isSinglePrintable(event.text)) {
    const keyboard = dispatchKey(printableKeyEvent(event));
    if (!keyboard.ok || keyboard.value.handled) return keyboard;
  }
  const handled = invokeInputSync("text", onText, event, asyncHandlerConfigured);
  if (!handled.ok) return handled;
  return receipt(event, "text", handled.value, focusedNodeId, null, null);
}

export async function dispatchTextEventAsync(
  event: InputTextEvent,
  focusedTextInput: boolean,
  dispatchKey: (event: InputKeyEvent) => Promise<InteractionResult<InputInteractionReceipt>>,
  onText: AsyncTextHandler | undefined,
  focusedNodeId: bigint | null,
  receipt: InteractionReceipt<InputInteractionReceipt>,
  lifecycle?: InputInteractionLifecycle,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (!focusedTextInput && event.composition === undefined && isSinglePrintable(event.text)) {
    const keyboard = await dispatchKey(printableKeyEvent(event));
    if (!keyboard.ok || keyboard.value.handled) return keyboard;
  }
  const handled = await invokeInputAsync("text", onText, event, lifecycle);
  if (!handled.ok) return handled;
  return receipt(event, "text", handled.value, focusedNodeId, null, null);
}

function associatedTextEvent(event: InputKeyEvent): InputTextEvent {
  return Object.freeze({
    type: "text",
    text: event.text ?? "",
    routeGeneration: event.routeGeneration,
    sourceKeyEvent: event,
  });
}
