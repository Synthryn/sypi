import type {
  FocusManager,
  InteractionResult,
  KeyboardRouter,
  KeyboardOutcome,
  CommandInvocation,
  PointerOutcome,
} from "@sytui/core";
import type {
  InputFocusEvent,
  InputKeyEvent,
  InputParserEvent,
  InputResizeEvent,
  InputSignalEvent,
  InputTextEvent,
} from "./index.ts";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import {
  handlerError,
  invokeCommandAsync,
  invokeCommandSync,
  invokeInputAsync,
  invokeInputSync,
} from "./interaction-handlers.ts";
import {
  dispatchKeyText,
  dispatchKeyTextAsync,
  dispatchKeyboardEvent,
  dispatchTextEvent,
  dispatchTextEventAsync,
  isKeyRelease,
  keyTextReceipt,
} from "./interaction-keyboard.ts";
import { failure, success } from "./interaction-dispatch-support.ts";
import type {
  InputInteractionAsyncCompositionHandler,
  InputInteractionAsyncCommandHandler,
  InputInteractionAsyncKeyHandler,
  InputInteractionAsyncSignalHandler,
  InputInteractionAsyncTextHandler,
  InputInteractionCommandHandler,
  InputInteractionCompositionHandler,
  InputInteractionHostSnapshot,
  InputInteractionKeyHandler,
  InputInteractionReceipt,
  InputInteractionRoute,
  InputInteractionTextHandler,
} from "./interaction-host.ts";
import { isFocusedTextInput } from "./interaction-event-normalization.ts";

type Receipt = (
  event: InputParserEvent,
  route: InputInteractionRoute,
  handled: boolean,
  targetId: bigint | null,
  command: CommandInvocation | null,
  keyboard: KeyboardOutcome | null,
  pointer?: PointerOutcome | null,
) => InteractionResult<InputInteractionReceipt>;

export interface LifecycleContext {
  readonly keyboard: KeyboardRouter;
  readonly focus: FocusManager;
  readonly artifactSnapshot: InputInteractionArtifactSnapshot | null;
  readonly onCommand: InputInteractionCommandHandler | undefined;
  readonly onCommandAsync: InputInteractionAsyncCommandHandler | undefined;
  readonly onKey: InputInteractionKeyHandler | undefined;
  readonly onKeyAsync: InputInteractionAsyncKeyHandler | undefined;
  readonly onComposition: InputInteractionCompositionHandler | undefined;
  readonly onCompositionAsync: InputInteractionAsyncCompositionHandler | undefined;
  readonly onFocus: ((event: InputFocusEvent) => void) | undefined;
  readonly onFocusAsync: ((event: InputFocusEvent) => void | Promise<void>) | undefined;
  readonly onSignal: ((event: InputSignalEvent) => void) | undefined;
  readonly onSignalAsync: InputInteractionAsyncSignalHandler | undefined;
  readonly onResize: ((event: InputResizeEvent) => void) | undefined;
  readonly onText: InputInteractionTextHandler | undefined;
  readonly onTextAsync: InputInteractionAsyncTextHandler | undefined;
  readonly cancelPointer: () => InteractionResult<PointerOutcome>;
  readonly cancelPointerAsync: () => Promise<InteractionResult<PointerOutcome>>;
  readonly dispatchKey: (event: InputKeyEvent) => InteractionResult<InputInteractionReceipt>;
  readonly dispatchKeyAsync: (
    event: InputKeyEvent,
  ) => Promise<InteractionResult<InputInteractionReceipt>>;
  readonly receipt: Receipt;
  readonly setTerminalFocused: (focused: boolean) => void;
  readonly setViewport: (viewport: InputInteractionHostSnapshot["viewport"]) => void;
  readonly compositionActive: boolean;
  readonly setCompositionActive: (active: boolean) => void;
  readonly routeGeneration: string | null;
  readonly setRouteGeneration: (generation: string) => void;
}

function compositionCancel(routeGeneration: string): InputTextEvent {
  return {
    type: "text",
    text: "",
    composition: "cancel",
    preedit: "",
    compositionCursor: 0,
    selectionStart: 0,
    selectionEnd: 0,
    routeGeneration,
  };
}

function cancelComposition(
  context: LifecycleContext,
  routeGeneration: string,
): InteractionResult<boolean> {
  if (!context.compositionActive) return success(true);
  try {
    (context.onComposition ?? context.onText)?.(compositionCancel(routeGeneration));
    context.setCompositionActive(false);
  } catch (cause: unknown) {
    return failure(handlerError("composition", cause));
  }
  return success(true);
}

async function cancelCompositionAsync(
  context: LifecycleContext,
  routeGeneration: string,
): Promise<InteractionResult<boolean>> {
  if (!context.compositionActive) return success(true);
  try {
    if (context.onCompositionAsync !== undefined) {
      await context.onCompositionAsync(compositionCancel(routeGeneration));
    } else if (context.onComposition !== undefined || context.onTextAsync !== undefined) {
      await (context.onComposition ?? context.onTextAsync ?? context.onText)?.(
        compositionCancel(routeGeneration),
      );
    }
    context.setCompositionActive(false);
  } catch (cause: unknown) {
    return failure(handlerError("composition", cause));
  }
  return success(true);
}

export function synchronizeInteractionRoute(
  context: LifecycleContext,
  routeGeneration: string,
): InteractionResult<boolean> {
  const previous = context.routeGeneration;
  context.setRouteGeneration(routeGeneration);
  if (previous === null || previous === routeGeneration) return success(true);
  const cancelled = context.cancelPointer();
  if (!cancelled.ok) return cancelled;
  return cancelComposition(context, previous);
}

export async function synchronizeInteractionRouteAsync(
  context: LifecycleContext,
  routeGeneration: string,
): Promise<InteractionResult<boolean>> {
  const previous = context.routeGeneration;
  context.setRouteGeneration(routeGeneration);
  if (previous === null || previous === routeGeneration) return success(true);
  const cancelled = await context.cancelPointerAsync();
  if (!cancelled.ok) return failure(cancelled.error);
  return cancelCompositionAsync(context, previous);
}

export function dispatchInteractionFocus(
  context: LifecycleContext,
  event: InputFocusEvent,
): InteractionResult<InputInteractionReceipt> {
  context.setTerminalFocused(event.focused);
  if (!event.focused) {
    const cancelled = context.cancelPointer();
    if (!cancelled.ok) return failure(cancelled.error);
    const composition = cancelComposition(context, event.routeGeneration);
    if (!composition.ok) return failure(composition.error);
  }
  try {
    context.onFocus?.(event);
  } catch (cause: unknown) {
    return failure(handlerError("focus", cause));
  }
  return context.receipt(event, "focus", true, context.focus.state.focusedNodeId, null, null);
}

export async function dispatchInteractionFocusAsync(
  context: LifecycleContext,
  event: InputFocusEvent,
): Promise<InteractionResult<InputInteractionReceipt>> {
  context.setTerminalFocused(event.focused);
  if (!event.focused) {
    const cancelled = await context.cancelPointerAsync();
    if (!cancelled.ok) return failure(cancelled.error);
    const composition = await cancelCompositionAsync(context, event.routeGeneration);
    if (!composition.ok) return failure(composition.error);
  }
  try {
    if (context.onFocusAsync !== undefined) await context.onFocusAsync(event);
    else context.onFocus?.(event);
  } catch (cause: unknown) {
    return failure(handlerError("focus", cause));
  }
  return context.receipt(event, "focus", true, context.focus.state.focusedNodeId, null, null);
}

export function dispatchInteractionSignal(
  context: LifecycleContext,
  event: InputSignalEvent,
): InteractionResult<InputInteractionReceipt> {
  if (event.signal === "suspend") {
    const composition = cancelComposition(context, event.routeGeneration);
    if (!composition.ok) return failure(composition.error);
  }
  try {
    context.onSignal?.(event);
  } catch (cause: unknown) {
    return failure(handlerError("signal", cause));
  }
  return context.receipt(event, "ignored", false, null, null, null);
}

export async function dispatchInteractionSignalAsync(
  context: LifecycleContext,
  event: InputSignalEvent,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (event.signal === "suspend") {
    const composition = await cancelCompositionAsync(context, event.routeGeneration);
    if (!composition.ok) return failure(composition.error);
  }
  try {
    if (context.onSignalAsync !== undefined) await context.onSignalAsync(event);
    else context.onSignal?.(event);
  } catch (cause: unknown) {
    return failure(handlerError("signal", cause));
  }
  return context.receipt(event, "ignored", false, null, null, null);
}

export function dispatchInteractionResize(
  context: LifecycleContext,
  event: InputResizeEvent,
): InteractionResult<InputInteractionReceipt> {
  try {
    context.onResize?.(event);
  } catch (cause: unknown) {
    return failure(handlerError("resize", cause));
  }
  context.setViewport(Object.freeze({ columns: event.columns, rows: event.rows }));
  return context.receipt(event, "resize", true, context.focus.state.focusedNodeId, null, null);
}

export function dispatchInteractionText(
  context: LifecycleContext,
  event: InputTextEvent,
): InteractionResult<InputInteractionReceipt> {
  const composition = event.composition !== undefined;
  const handler = composition ? (context.onComposition ?? context.onText) : context.onText;
  const asyncHandlerConfigured = composition
    ? context.onCompositionAsync !== undefined || context.onTextAsync !== undefined
    : context.onTextAsync !== undefined;
  const result = dispatchTextEvent(
    event,
    isFocusedTextInput(context.artifactSnapshot, context.focus.state.focusedNodeId),
    context.dispatchKey,
    handler,
    asyncHandlerConfigured,
    context.focus.state.focusedNodeId,
    context.receipt,
  );
  if (result.ok) updateCompositionState(context, event);
  return result;
}

export async function dispatchInteractionTextAsync(
  context: LifecycleContext,
  event: InputTextEvent,
): Promise<InteractionResult<InputInteractionReceipt>> {
  const composition = event.composition !== undefined;
  const handler = composition
    ? (context.onCompositionAsync ?? context.onComposition ?? context.onTextAsync ?? context.onText)
    : (context.onTextAsync ?? context.onText);
  const result = await dispatchTextEventAsync(
    event,
    isFocusedTextInput(context.artifactSnapshot, context.focus.state.focusedNodeId),
    context.dispatchKeyAsync,
    handler,
    context.focus.state.focusedNodeId,
    context.receipt,
  );
  if (result.ok) updateCompositionState(context, event);
  return result;
}

export function dispatchInteractionKey(
  context: LifecycleContext,
  event: InputKeyEvent,
): InteractionResult<InputInteractionReceipt> {
  if (isKeyRelease(event)) return context.receipt(event, "ignored", false, null, null, null);
  const outcome = dispatchKeyboardEvent(context.keyboard, context.focus, event);
  if (!outcome.ok) return failure(outcome.error);
  if (outcome.value.command !== null) {
    const handler = invokeCommandSync(
      context.onCommand,
      outcome.value.command,
      context.onCommandAsync !== undefined,
    );
    if (!handler.ok) return handler;
  } else {
    if (event.key === "escape" && event.modifiers.length === 0) {
      const escaped = context.focus.handleEscape();
      if (!escaped.ok) return failure(escaped.error);
      if (escaped.value.handled) {
        return context.receipt(
          event,
          "keyboard",
          true,
          outcome.value.targetId,
          null,
          outcome.value,
        );
      }
    }
    if (event.modifiers.length === 0 && (event.key === "tab" || event.key === "previous")) {
      const moved = context.focus.move(event.key === "tab" ? "next" : "previous");
      if (!moved.ok) return failure(moved.error);
      if (moved.value !== null) {
        return context.receipt(event, "keyboard", true, moved.value, null, outcome.value);
      }
    }
    const focusedNodeId = context.focus.state.focusedNodeId;
    const focusedTextInput = isFocusedTextInput(context.artifactSnapshot, focusedNodeId);
    const handler = invokeInputSync("key", context.onKey, event, context.onKeyAsync !== undefined);
    if (!handler.ok) return handler;
    if (handler.value) {
      return context.receipt(event, "keyboard", true, outcome.value.targetId, null, outcome.value);
    }
    const text = dispatchKeyText(
      event,
      focusedTextInput,
      context.onText,
      context.onTextAsync !== undefined,
    );
    if (text !== null) {
      if (!text.ok) return text;
      return keyTextReceipt(event, outcome.value, text.value, focusedNodeId, context.receipt);
    }
    return context.receipt(
      event,
      "keyboard",
      outcome.value.handled,
      outcome.value.targetId,
      null,
      outcome.value,
    );
  }
  return context.receipt(
    event,
    "keyboard",
    outcome.value.handled,
    outcome.value.targetId,
    outcome.value.command,
    outcome.value,
  );
}

export async function dispatchInteractionKeyAsync(
  context: LifecycleContext,
  event: InputKeyEvent,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (isKeyRelease(event)) return context.receipt(event, "ignored", false, null, null, null);
  const outcome = dispatchKeyboardEvent(context.keyboard, context.focus, event);
  if (!outcome.ok) return failure(outcome.error);
  if (outcome.value.command !== null) {
    const handler = await invokeCommandAsync(
      context.onCommandAsync ?? context.onCommand,
      outcome.value.command,
    );
    if (!handler.ok) return handler;
  } else {
    if (event.key === "escape" && event.modifiers.length === 0) {
      const escaped = context.focus.handleEscape();
      if (!escaped.ok) return failure(escaped.error);
      if (escaped.value.handled) {
        return context.receipt(
          event,
          "keyboard",
          true,
          outcome.value.targetId,
          null,
          outcome.value,
        );
      }
    }
    if (event.modifiers.length === 0 && (event.key === "tab" || event.key === "previous")) {
      const moved = context.focus.move(event.key === "tab" ? "next" : "previous");
      if (!moved.ok) return failure(moved.error);
      if (moved.value !== null) {
        return context.receipt(event, "keyboard", true, moved.value, null, outcome.value);
      }
    }
    const focusedNodeId = context.focus.state.focusedNodeId;
    const focusedTextInput = isFocusedTextInput(context.artifactSnapshot, focusedNodeId);
    const handler = await invokeInputAsync("key", context.onKeyAsync ?? context.onKey, event);
    if (!handler.ok) return handler;
    if (handler.value) {
      return context.receipt(event, "keyboard", true, outcome.value.targetId, null, outcome.value);
    }
    const text = await dispatchKeyTextAsync(
      event,
      focusedTextInput,
      context.onTextAsync ?? context.onText,
    );
    if (text !== null) {
      if (!text.ok) return text;
      return keyTextReceipt(event, outcome.value, text.value, focusedNodeId, context.receipt);
    }
    return context.receipt(
      event,
      "keyboard",
      outcome.value.handled,
      outcome.value.targetId,
      null,
      outcome.value,
    );
  }
  return context.receipt(
    event,
    "keyboard",
    outcome.value.handled,
    outcome.value.targetId,
    outcome.value.command,
    outcome.value,
  );
}

function updateCompositionState(context: LifecycleContext, event: InputTextEvent): void {
  if (event.composition === "start" || event.composition === "update") {
    context.setCompositionActive(true);
  } else if (event.composition !== undefined) {
    context.setCompositionActive(false);
  }
}
