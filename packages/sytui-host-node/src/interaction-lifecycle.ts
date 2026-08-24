import type {
  FocusManager,
  InteractionError,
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
  type InputInteractionLifecycle,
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

interface CompositionOwnership {
  readonly routeGeneration: string;
  readonly focusedNodeId: bigint | null;
}

/**
 * Keep composition identity beside the host's stable focus manager. The
 * lifecycle context is intentionally short-lived, so storing only a boolean
 * there cannot distinguish a stale IME update after focus or route changes.
 */
const compositionOwnership = new WeakMap<FocusManager, CompositionOwnership>();
const rejectedCompositionOwnership = new WeakMap<FocusManager, CompositionOwnership>();

export const ASYNC_INTERACTION_ABORTED: InteractionError = Object.freeze({
  code: "interaction-event-failed",
  operation: "interaction.dispatch",
  expected: Object.freeze(["a live asynchronous interaction dispatch"]),
  received: Object.freeze(["the asynchronous interaction dispatch was cancelled"]),
  remedy: "discard the stale input result and dispatch the event again",
  severity: "error",
  redacted: true,
});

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
  readonly onFocusAsync:
    | ((event: InputFocusEvent, context?: { readonly signal: AbortSignal }) => void | Promise<void>)
    | undefined;
  readonly onSignal: ((event: InputSignalEvent) => void) | undefined;
  readonly onSignalAsync: InputInteractionAsyncSignalHandler | undefined;
  readonly onResize: ((event: InputResizeEvent) => void) | undefined;
  readonly onText: InputInteractionTextHandler | undefined;
  readonly onTextAsync: InputInteractionAsyncTextHandler | undefined;
  readonly lifecycle: InputInteractionLifecycle | undefined;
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
  readonly isCurrent: () => boolean;
}

function assertCurrent(context: LifecycleContext): InteractionResult<boolean> {
  return context.isCurrent() ? success(true) : failure(ASYNC_INTERACTION_ABORTED);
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

function currentCompositionOwner(context: LifecycleContext): CompositionOwnership | null {
  const owner = compositionOwnership.get(context.focus);
  if (owner !== undefined) return owner;
  if (!context.compositionActive || context.routeGeneration === null) return null;
  return {
    routeGeneration: context.routeGeneration,
    focusedNodeId: context.focus.state.focusedNodeId,
  };
}

function setCompositionOwner(context: LifecycleContext, event: InputTextEvent): void {
  rejectedCompositionOwnership.delete(context.focus);
  compositionOwnership.set(context.focus, {
    routeGeneration: event.routeGeneration,
    focusedNodeId: context.focus.state.focusedNodeId,
  });
  context.setCompositionActive(true);
}

function clearCompositionOwner(
  context: LifecycleContext,
  rejected: CompositionOwnership | null = null,
): void {
  compositionOwnership.delete(context.focus);
  if (rejected === null) rejectedCompositionOwnership.delete(context.focus);
  else rejectedCompositionOwnership.set(context.focus, rejected);
  context.setCompositionActive(false);
}

function sameCompositionOwner(
  owner: CompositionOwnership,
  context: LifecycleContext,
  event: InputTextEvent,
): boolean {
  return (
    owner.routeGeneration === event.routeGeneration &&
    owner.focusedNodeId === context.focus.state.focusedNodeId
  );
}

function rejectStaleComposition(
  context: LifecycleContext,
  event: InputTextEvent,
): InteractionResult<boolean> {
  const owner = currentCompositionOwner(context);
  if (owner === null) {
    const rejected = rejectedCompositionOwnership.get(context.focus);
    if (rejected === undefined || event.composition === "start") {
      if (event.composition === "start") rejectedCompositionOwnership.delete(context.focus);
      return success(true);
    }
    return success(false);
  }
  if (sameCompositionOwner(owner, context, event)) return success(true);
  const cancelled = cancelComposition(context);
  if (!cancelled.ok) return cancelled;
  return success(false);
}

async function rejectStaleCompositionAsync(
  context: LifecycleContext,
  event: InputTextEvent,
): Promise<InteractionResult<boolean>> {
  const owner = currentCompositionOwner(context);
  if (owner === null) {
    const rejected = rejectedCompositionOwnership.get(context.focus);
    if (rejected === undefined || event.composition === "start") {
      if (event.composition === "start") rejectedCompositionOwnership.delete(context.focus);
      return success(true);
    }
    return success(false);
  }
  if (sameCompositionOwner(owner, context, event)) return success(true);
  const cancelled = await cancelCompositionAsync(context);
  if (!cancelled.ok) return cancelled;
  return success(false);
}

function cancelComposition(context: LifecycleContext): InteractionResult<boolean> {
  const owner = currentCompositionOwner(context);
  if (owner === null) return success(true);
  try {
    const cancelled = invokeInputSync(
      "text",
      context.onComposition ?? context.onText,
      compositionCancel(owner.routeGeneration),
      context.onCompositionAsync !== undefined || context.onTextAsync !== undefined,
    );
    if (!cancelled.ok) return cancelled;
    clearCompositionOwner(context, owner);
  } catch (cause: unknown) {
    return failure(handlerError("composition", cause));
  }
  return success(true);
}

/** Cancel composition before another host-owned focus transition. */
export function cancelInteractionComposition(
  context: LifecycleContext,
): InteractionResult<boolean> {
  return cancelComposition(context);
}

async function cancelCompositionAsync(
  context: LifecycleContext,
): Promise<InteractionResult<boolean>> {
  const owner = currentCompositionOwner(context);
  if (owner === null) return success(true);
  try {
    const handler =
      context.onCompositionAsync ?? context.onComposition ?? context.onTextAsync ?? context.onText;
    const cancelled = await invokeInputAsync(
      "composition",
      handler,
      compositionCancel(owner.routeGeneration),
      context.lifecycle,
    );
    if (!cancelled.ok) return failure(cancelled.error);
    const current = assertCurrent(context);
    if (!current.ok) return current;
    clearCompositionOwner(context, owner);
  } catch (cause: unknown) {
    return failure(handlerError("composition", cause));
  }
  return success(true);
}

/** Await composition cancellation before an asynchronous focus transition. */
export function cancelInteractionCompositionAsync(
  context: LifecycleContext,
): Promise<InteractionResult<boolean>> {
  return cancelCompositionAsync(context);
}

export function synchronizeInteractionRoute(
  context: LifecycleContext,
  routeGeneration: string,
): InteractionResult<boolean> {
  const previous = context.routeGeneration;
  if (previous === null) {
    context.setRouteGeneration(routeGeneration);
    return success(true);
  }
  if (previous === routeGeneration) return success(true);
  const composition = cancelComposition(context);
  if (!composition.ok) return composition;
  const cancelled = context.cancelPointer();
  if (!cancelled.ok) return cancelled;
  context.setRouteGeneration(routeGeneration);
  return success(true);
}

export async function synchronizeInteractionRouteAsync(
  context: LifecycleContext,
  routeGeneration: string,
): Promise<InteractionResult<boolean>> {
  const previous = context.routeGeneration;
  if (previous === null) {
    context.setRouteGeneration(routeGeneration);
    return success(true);
  }
  if (previous === routeGeneration) return success(true);
  const composition = await cancelCompositionAsync(context);
  if (!composition.ok) return composition;
  const current = assertCurrent(context);
  if (!current.ok) return current;
  const cancelled = await context.cancelPointerAsync();
  if (!cancelled.ok) return failure(cancelled.error);
  const afterPointer = assertCurrent(context);
  if (!afterPointer.ok) return afterPointer;
  context.setRouteGeneration(routeGeneration);
  return success(true);
}

export function dispatchInteractionFocus(
  context: LifecycleContext,
  event: InputFocusEvent,
): InteractionResult<InputInteractionReceipt> {
  if (!event.focused) {
    const composition = cancelComposition(context);
    if (!composition.ok) return failure(composition.error);
    const cancelled = context.cancelPointer();
    if (!cancelled.ok) return failure(cancelled.error);
  }
  context.setTerminalFocused(event.focused);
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
  if (!event.focused) {
    const composition = await cancelCompositionAsync(context);
    if (!composition.ok) return failure(composition.error);
    const cancelled = await context.cancelPointerAsync();
    if (!cancelled.ok) return failure(cancelled.error);
    const current = assertCurrent(context);
    if (!current.ok) return current;
  }
  context.setTerminalFocused(event.focused);
  try {
    if (context.onFocusAsync !== undefined) {
      const focused = await invokeInputAsync(
        "focus",
        context.onFocusAsync,
        event,
        context.lifecycle,
      );
      if (!focused.ok) return failure(focused.error);
    } else context.onFocus?.(event);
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
    const composition = cancelComposition(context);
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
    const composition = await cancelCompositionAsync(context);
    if (!composition.ok) return failure(composition.error);
    const current = assertCurrent(context);
    if (!current.ok) return current;
  }
  try {
    if (context.onSignalAsync !== undefined) {
      const signaled = await invokeInputAsync(
        "signal",
        context.onSignalAsync,
        event,
        context.lifecycle,
      );
      if (!signaled.ok) return failure(signaled.error);
    } else context.onSignal?.(event);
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
  const ownership = rejectStaleComposition(context, event);
  if (!ownership.ok) return failure(ownership.error);
  if (!ownership.value && event.composition !== "start") {
    return context.receipt(event, "text", false, context.focus.state.focusedNodeId, null, null);
  }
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
  const ownership = await rejectStaleCompositionAsync(context, event);
  if (!ownership.ok) return failure(ownership.error);
  const current = assertCurrent(context);
  if (!current.ok) return current;
  if (!ownership.value && event.composition !== "start") {
    return context.receipt(event, "text", false, context.focus.state.focusedNodeId, null, null);
  }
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
    context.lifecycle,
  );
  if (!result.ok) return result;
  const afterHandler = assertCurrent(context);
  if (!afterHandler.ok) return result;
  updateCompositionState(context, event);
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
      const composition = cancelComposition(context);
      if (!composition.ok) return failure(composition.error);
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
      context.lifecycle,
    );
    if (!handler.ok) return handler;
  } else {
    if (event.key === "escape" && event.modifiers.length === 0) {
      const composition = await cancelCompositionAsync(context);
      if (!composition.ok) return failure(composition.error);
      const current = assertCurrent(context);
      if (!current.ok) return current;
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
      const composition = await cancelCompositionAsync(context);
      if (!composition.ok) return failure(composition.error);
      const current = assertCurrent(context);
      if (!current.ok) return current;
      const moved = context.focus.move(event.key === "tab" ? "next" : "previous");
      if (!moved.ok) return failure(moved.error);
      if (moved.value !== null) {
        return context.receipt(event, "keyboard", true, moved.value, null, outcome.value);
      }
    }
    const focusedNodeId = context.focus.state.focusedNodeId;
    const focusedTextInput = isFocusedTextInput(context.artifactSnapshot, focusedNodeId);
    const handler = await invokeInputAsync(
      "key",
      context.onKeyAsync ?? context.onKey,
      event,
      context.lifecycle,
    );
    if (!handler.ok) return handler;
    if (handler.value) {
      return context.receipt(event, "keyboard", true, outcome.value.targetId, null, outcome.value);
    }
    const text = await dispatchKeyTextAsync(
      event,
      focusedTextInput,
      context.onTextAsync ?? context.onText,
      context.lifecycle,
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
    setCompositionOwner(context, event);
  } else if (event.composition !== undefined) {
    clearCompositionOwner(context);
  }
}
