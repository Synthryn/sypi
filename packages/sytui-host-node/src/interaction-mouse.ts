import {
  type CommandInvocation,
  type CommandRegistry,
  type EventDispatcher,
  type FocusManager,
  type HitTestResult,
  type HitTester,
  type InteractionError,
  type InteractionResult,
  type PointerButton,
  type PointerEventMetadata,
  type PointerOutcome,
  type PointerRouter,
  HoverOwnerTracker,
} from "@sytui/core";
import type { InputMouseEvent } from "./input-parser-types.ts";
import {
  normalizedPointerCommandGesture,
  pointerInput,
  pointerMetadata,
} from "./interaction-event-normalization.ts";
import {
  handlerError,
  invokeCommandAsync,
  invokeCommandSync,
  invokeInputAsync,
  invokeInputSync,
  rejectInteractionOnAbort,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";
import { ASYNC_INTERACTION_ABORTED } from "./interaction-lifecycle.ts";
import {
  createCommandContext,
  dispatchPointerCommand,
  failure,
  success,
} from "./interaction-dispatch-support.ts";
import { pointerTargetEnabled } from "./interaction-wheel.ts";
import {
  dispatchPointerLifecycle,
  hasActivePointerForRoute,
  needsPointerCommand,
  nextActivePointerState,
  type ActivePointerState,
} from "./interaction-pointer-state.ts";

const POINTER_ID = 0;

interface PendingHoverMotion {
  readonly event: InputMouseEvent;
  readonly handler: InputAsyncMouseHandler;
  readonly lifecycle: InputInteractionLifecycle | undefined;
}

interface HoverMotionQueue {
  failure: InteractionError | null;
  pending: PendingHoverMotion | null;
  running: boolean;
  aborted: boolean;
  currentRelease: (() => void) | undefined;
  removeAbortListener: (() => void) | undefined;
}

const HOVER_ABORTED = Symbol("sytui-hover-aborted");

interface HoverFallbackOperation {
  readonly value: typeof HOVER_ABORTED | InputMouseHandlerResult | Promise<InputMouseHandlerResult>;
  readonly release: () => void;
}

/**
 * Bare motion is not a pointer lifecycle transition, so keep its committed
 * hover owner beside the host's pointer router rather than arming a drag in
 * the core router. The weak key makes the state host-scoped without retaining
 * closed interaction hosts. HoverOwnerTracker bounds every transition to the
 * old and new owner, which keeps an idle motion from invalidating a frame when
 * the pointer remains over the same owner.
 */
const hoverOwners = new WeakMap<PointerRouter, HoverOwnerTracker>();
/**
 * Async fallback handlers are application code and may wait on I/O. Keep one
 * in flight per pointer and retain only its newest uncaptured motion. This
 * makes a terminal motion flood finite without changing the lossless press,
 * release, wheel, or captured-drag paths.
 */
const hoverMotionQueues = new WeakMap<PointerRouter, HoverMotionQueue>();

type InputMouseHandlerResult = boolean | void;
type InputMouseHandler = (event: InputMouseEvent) => InputMouseHandlerResult;
type InputAsyncMouseHandler = (
  event: InputMouseEvent,
  context?: { readonly signal: AbortSignal },
) => InputMouseHandlerResult | Promise<InputMouseHandlerResult>;
type InputCommandHandler = (invocation: CommandInvocation) => undefined;
type InputAsyncCommandHandler = (
  invocation: CommandInvocation,
  context?: { readonly signal: AbortSignal },
) => void | Promise<void>;

export interface MouseDispatchOptions<Receipt> {
  readonly activePointer: ActivePointerState | null;
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly pointerTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean;
  readonly beforeFocus?: () => InteractionResult<boolean>;
  readonly beforeFocusAsync?: () => Promise<InteractionResult<boolean>>;
  readonly onCommand: InputCommandHandler | undefined;
  readonly onCommandAsync: InputAsyncCommandHandler | undefined;
  readonly onMouse: InputMouseHandler | undefined;
  readonly onMouseAsync: InputAsyncMouseHandler | undefined;
  readonly lifecycle: InputInteractionLifecycle | undefined;
  readonly isCurrent?: () => boolean;
  readonly pointer: PointerRouter;
  readonly receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
    command: CommandInvocation | null,
    pointer: PointerOutcome | null,
  ) => InteractionResult<Receipt>;
  readonly setActivePointer: (activePointer: ActivePointerState | null) => void;
  readonly setPointerMetadata: (pointer: PointerEventMetadata | null) => void;
}

interface PreparedMouseEvent {
  readonly activePointer: ActivePointerState | null;
  readonly button: PointerButton;
  readonly event: InputMouseEvent;
  readonly input: Parameters<typeof dispatchPointerLifecycle>[1];
  readonly outcome: PointerOutcome;
  readonly pointer: PointerEventMetadata;
}

export function dispatchMouseEvent<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number = event.delta,
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
): InteractionResult<Receipt> {
  if (isIgnoredMove(options.activePointer, event)) {
    return dispatchBareHover(options, event);
  }
  if (event.action === "wheel" && wheelDelta === 0 && wheelDeltaColumn === 0) {
    return options.receipt(event, false, null, null, null);
  }
  const prepared = prepareMouseEvent(options, event, wheelDelta, wheelDeltaColumn);
  if (!prepared.ok) return prepared;
  const command = dispatchMouseCommand(options, prepared.value);
  if (!command.ok) return command;
  const mouseHandled = dispatchMouseFallback(options, event, command.value);
  if (!mouseHandled.ok) return mouseHandled;
  return completeMouseReceipt(options, prepared.value, command.value, mouseHandled.value);
}

export async function dispatchMouseEventAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number = event.delta,
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
): Promise<InteractionResult<Receipt>> {
  if (options.isCurrent?.() === false) {
    return options.receipt(event, false, null, null, null);
  }
  if (isIgnoredMove(options.activePointer, event)) {
    return Promise.resolve(dispatchBareHoverAsync(options, event));
  }
  if (event.action === "wheel" && wheelDelta === 0 && wheelDeltaColumn === 0) {
    return options.receipt(event, false, null, null, null);
  }
  const prepared = await prepareMouseEventAsync(options, event, wheelDelta, wheelDeltaColumn);
  if (!prepared.ok) {
    if (prepared.error === ASYNC_INTERACTION_ABORTED) {
      return options.receipt(event, false, null, null, null);
    }
    return prepared;
  }
  if (options.isCurrent?.() === false) {
    return options.receipt(event, false, null, null, null);
  }
  const command = await dispatchMouseCommandAsync(options, prepared.value);
  if (!command.ok) return command;
  const mouseHandled = await dispatchMouseFallbackAsync(options, event, command.value);
  if (!mouseHandled.ok) return mouseHandled;
  return completeMouseReceipt(options, prepared.value, command.value, mouseHandled.value);
}

function isIgnoredMove(activePointer: ActivePointerState | null, event: InputMouseEvent): boolean {
  return event.action === "move" && !hasActivePointerForRoute(activePointer, event);
}

function dispatchBareHover<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): InteractionResult<Receipt> {
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return failure(hit.error);
  const target = hoverTarget(options, hit.value);
  const nextOwnerId = target?.ownerId ?? null;
  const changed = commitHoverOwner(options.pointer, nextOwnerId).invalidatedNodeIds.length > 0;
  const pointer: PointerOutcome = Object.freeze({
    activated: false,
    cancelled: false,
    captured: false,
    event: null,
    ownerId: nextOwnerId,
    targetId: target?.targetId ?? null,
  });
  const fallback = invokeInputSync(
    "mouse",
    options.onMouse,
    event,
    options.onMouseAsync !== undefined,
  );
  if (!fallback.ok) return fallback;
  return options.receipt(event, changed || fallback.value, target?.targetId ?? null, null, pointer);
}

function dispatchBareHoverAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): InteractionResult<Receipt> {
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return failure(hit.error);
  const target = hoverTarget(options, hit.value);
  const nextOwnerId = target?.ownerId ?? null;
  const changed = commitHoverOwner(options.pointer, nextOwnerId).invalidatedNodeIds.length > 0;
  const pointer: PointerOutcome = Object.freeze({
    activated: false,
    cancelled: false,
    captured: false,
    event: null,
    ownerId: nextOwnerId,
    targetId: target?.targetId ?? null,
  });
  const fallback = dispatchHoverFallbackAsync(options, event);
  if (!fallback.ok) return fallback;
  return options.receipt(event, changed || fallback.value, target?.targetId ?? null, null, pointer);
}

function dispatchHoverFallbackAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): InteractionResult<boolean> {
  if (options.onMouseAsync === undefined) {
    return invokeInputSync("mouse", options.onMouse, event);
  }
  if (options.lifecycle?.signal.aborted === true) return success(false);
  const queue =
    hoverMotionQueues.get(options.pointer) ??
    createHoverMotionQueue(options.pointer, options.lifecycle);
  hoverMotionQueues.set(options.pointer, queue);
  if (queue.failure !== null) {
    const error = queue.failure;
    queue.failure = null;
    retireHoverMotionQueue(options.pointer, queue);
    return failure(error);
  }
  if (queue.aborted) return success(false);
  if (queue.running) {
    queue.pending = Object.freeze({
      event,
      handler: options.onMouseAsync,
      lifecycle: options.lifecycle,
    });
    return success(false);
  }
  queue.running = true;
  const operation = startHoverFallback(options.onMouseAsync, event, options.lifecycle);
  if (!operation.ok) {
    queue.running = false;
    queue.failure = operation.error;
    retireHoverMotionQueue(options.pointer, queue);
    return failure(operation.error);
  }
  const fallback = operation.value;
  if (fallback.value === HOVER_ABORTED) {
    queue.running = false;
    retireHoverMotionQueue(options.pointer, queue);
    return success(false);
  }
  if (!isPromiseLike(fallback.value)) {
    fallback.release();
    queue.running = false;
    retireHoverMotionQueue(options.pointer, queue);
    return success(fallback.value !== false);
  }
  queue.currentRelease = fallback.release;
  void fallback.value.then(normalizeHoverResult).then(
    (result) => settleHoverFallback(options.pointer, queue, result),
    (cause: unknown) =>
      settleHoverFallback(options.pointer, queue, failure(handlerError("mouse", cause))),
  );
  return success(false);
}

function startHoverFallback(
  handler: InputAsyncMouseHandler,
  event: InputMouseEvent,
  lifecycle: InputInteractionLifecycle | undefined,
): InteractionResult<HoverFallbackOperation> {
  if (lifecycle?.signal.aborted === true) {
    return success({ value: HOVER_ABORTED, release: () => undefined });
  }
  let release: (() => void) | undefined;
  try {
    release = lifecycle?.beginCallback();
  } catch (cause: unknown) {
    return failure(handlerError("mouse", cause));
  }
  let released = false;
  const releaseOnce = (): void => {
    if (released) return;
    released = true;
    release?.();
  };
  try {
    const result = handler(
      event,
      lifecycle === undefined ? undefined : { signal: lifecycle.signal },
    );
    if (!isPromiseLike(result)) {
      releaseOnce();
      return success({ value: result, release: () => undefined });
    }
    const promise =
      lifecycle === undefined
        ? Promise.resolve(result)
        : rejectInteractionOnAbort(Promise.resolve(result), lifecycle.signal, () => HOVER_ABORTED);
    return success({ value: promise.finally(releaseOnce), release: releaseOnce });
  } catch (cause: unknown) {
    releaseOnce();
    return failure(handlerError("mouse", cause));
  }
}

function settleHoverFallback(
  pointer: PointerRouter,
  queue: HoverMotionQueue,
  result: InteractionResult<InputMouseHandlerResult>,
): void {
  queue.currentRelease = undefined;
  if (queue.aborted) {
    queue.pending = null;
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  if (!result.ok) queue.failure = result.error;
  const pending = queue.pending;
  queue.pending = null;
  if (pending === null) {
    queue.running = false;
    if (queue.failure === null) retireHoverMotionQueue(pointer, queue);
    return;
  }
  if (pending.lifecycle?.signal.aborted === true) {
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  const operation = startHoverFallback(pending.handler, pending.event, pending.lifecycle);
  if (!operation.ok) {
    queue.failure = operation.error;
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  const fallback = operation.value;
  if (fallback.value === HOVER_ABORTED) {
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
    return;
  }
  if (!isPromiseLike(fallback.value)) {
    fallback.release();
    settleHoverFallback(pointer, queue, success(fallback.value));
    return;
  }
  queue.currentRelease = fallback.release;
  void fallback.value.then(normalizeHoverResult).then(
    (next) => settleHoverFallback(pointer, queue, next),
    (cause: unknown) => settleHoverFallback(pointer, queue, failure(handlerError("mouse", cause))),
  );
}

function createHoverMotionQueue(
  pointer: PointerRouter,
  lifecycle: InputInteractionLifecycle | undefined,
): HoverMotionQueue {
  const queue: HoverMotionQueue = {
    failure: null,
    pending: null,
    running: false,
    aborted: false,
    currentRelease: undefined,
    removeAbortListener: undefined,
  };
  if (lifecycle === undefined) return queue;
  const abort = (): void => {
    queue.aborted = true;
    queue.pending = null;
    queue.failure = null;
    queue.currentRelease?.();
    queue.currentRelease = undefined;
    queue.running = false;
    retireHoverMotionQueue(pointer, queue);
  };
  lifecycle.signal.addEventListener("abort", abort, { once: true });
  queue.removeAbortListener = () => lifecycle.signal.removeEventListener("abort", abort);
  if (lifecycle.signal.aborted) abort();
  return queue;
}

function retireHoverMotionQueue(pointer: PointerRouter, queue: HoverMotionQueue): void {
  if (hoverMotionQueues.get(pointer) !== queue) return;
  queue.removeAbortListener?.();
  queue.removeAbortListener = undefined;
  hoverMotionQueues.delete(pointer);
}

function normalizeHoverResult(
  result: InputMouseHandlerResult,
): InteractionResult<InputMouseHandlerResult> {
  return success(result);
}

function isPromiseLike(
  value: InputMouseHandlerResult | Promise<InputMouseHandlerResult>,
): value is Promise<InputMouseHandlerResult> {
  return typeof value === "object" && value !== null && "then" in value;
}

function hoverTarget<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  hit: HitTestResult | null,
): HitTestResult | null {
  if (hit === null) return null;
  if (!options.pointerTargetAllowed(hit.targetId, hit.ownerId)) return null;
  const target = options.dispatcher.getTarget(hit.targetId);
  const owner = options.dispatcher.getTarget(hit.ownerId);
  if (!pointerTargetEnabled(target) || !pointerTargetEnabled(owner)) return null;
  return hit;
}

function prepareMouseEvent<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number,
  wheelDeltaColumn: number,
): InteractionResult<PreparedMouseEvent> {
  const pointer = pointerMetadata(
    event,
    wheelDelta,
    wheelDeltaColumn,
    options.activePointer ?? undefined,
  );
  const input = pointerInput(event, pointer, options.activePointer?.button);
  const button = input.kind === "wheel" ? null : input.button;
  if ((event.action === "move" || event.action === "release") && input.kind === "pointer") {
    const captured = captureDragPointer(options, button, event);
    if (!captured.ok) return captured;
  }
  const outcome = dispatchPointerLifecycle(options.pointer, input);
  if (!outcome.ok) {
    if (event.action === "release") options.setActivePointer(null);
    return failure(outcome.error);
  }
  if (event.action === "press") {
    const focused = focusMouseTarget(options, outcome.value);
    if (!focused.ok) {
      const rolledBack = options.pointer.cancel(POINTER_ID);
      options.setActivePointer(null);
      options.setPointerMetadata(null);
      if (!rolledBack.ok) return failure(rolledBack.error);
      return failure(focused.error);
    }
  }
  const activePointer = nextActivePointerState(event, outcome.value, options.activePointer);
  options.setActivePointer(activePointer);
  if (input.kind === "pointer") {
    options.setPointerMetadata(activePointer === null ? null : pointer);
  }
  if (event.action !== "move" || options.activePointer !== null) {
    commitHoverOwner(options.pointer, outcome.value.ownerId);
  }
  return success({
    activePointer: options.activePointer,
    event,
    pointer,
    input,
    button,
    outcome: outcome.value,
  });
}

async function prepareMouseEventAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  wheelDelta: number,
  wheelDeltaColumn: number,
): Promise<InteractionResult<PreparedMouseEvent>> {
  const pointer = pointerMetadata(
    event,
    wheelDelta,
    wheelDeltaColumn,
    options.activePointer ?? undefined,
  );
  const input = pointerInput(event, pointer, options.activePointer?.button);
  const button = input.kind === "wheel" ? null : input.button;
  if ((event.action === "move" || event.action === "release") && input.kind === "pointer") {
    const captured = captureDragPointer(options, button, event);
    if (!captured.ok) return captured;
  }
  const outcome = dispatchPointerLifecycle(options.pointer, input);
  if (!outcome.ok) {
    if (event.action === "release") options.setActivePointer(null);
    return failure(outcome.error);
  }
  if (event.action === "press") {
    const focused = await focusMouseTargetAsync(options, outcome.value);
    if (options.isCurrent?.() === false) return failure(ASYNC_INTERACTION_ABORTED);
    if (!focused.ok) {
      const rolledBack = options.pointer.cancel(POINTER_ID);
      options.setActivePointer(null);
      options.setPointerMetadata(null);
      if (!rolledBack.ok) return failure(rolledBack.error);
      return failure(focused.error);
    }
  }
  const activePointer = nextActivePointerState(event, outcome.value, options.activePointer);
  options.setActivePointer(activePointer);
  if (input.kind === "pointer") {
    options.setPointerMetadata(activePointer === null ? null : pointer);
  }
  if (event.action !== "move" || options.activePointer !== null) {
    commitHoverOwner(options.pointer, outcome.value.ownerId);
  }
  return success({
    activePointer: options.activePointer,
    event,
    pointer,
    input,
    button,
    outcome: outcome.value,
  });
}

function focusMouseTarget<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  outcome: PointerOutcome,
): InteractionResult<boolean> {
  if (outcome.targetId === null || outcome.ownerId === null) return success(false);
  if (!options.pointerTargetAllowed(outcome.targetId, outcome.ownerId)) {
    return success(false);
  }
  const target = options.dispatcher.getTarget(outcome.targetId);
  const owner = options.dispatcher.getTarget(outcome.ownerId);
  if (!pointerTargetEnabled(target) || owner?.focusable !== true || !pointerTargetEnabled(owner)) {
    return success(false);
  }
  if (options.focus.state.focusedNodeId === outcome.ownerId) return success(false);
  const beforeFocus = options.beforeFocus?.() ?? success(true);
  if (!beforeFocus.ok) return beforeFocus;
  const focused = options.focus.focus(outcome.ownerId);
  return focused.ok ? success(true) : failure(focused.error);
}

async function focusMouseTargetAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  outcome: PointerOutcome,
): Promise<InteractionResult<boolean>> {
  if (outcome.targetId === null || outcome.ownerId === null) return success(false);
  if (!options.pointerTargetAllowed(outcome.targetId, outcome.ownerId)) {
    return success(false);
  }
  const target = options.dispatcher.getTarget(outcome.targetId);
  const owner = options.dispatcher.getTarget(outcome.ownerId);
  if (!pointerTargetEnabled(target) || owner?.focusable !== true || !pointerTargetEnabled(owner)) {
    return success(false);
  }
  if (options.focus.state.focusedNodeId === outcome.ownerId) return success(false);
  const beforeFocus =
    options.beforeFocusAsync === undefined
      ? (options.beforeFocus?.() ?? success(true))
      : await options.beforeFocusAsync();
  if (options.isCurrent?.() === false) return failure(ASYNC_INTERACTION_ABORTED);
  if (!beforeFocus.ok) return beforeFocus;
  const focused = options.focus.focus(outcome.ownerId);
  return focused.ok ? success(true) : failure(focused.error);
}

function captureDragPointer<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  button: PointerButton,
  event: InputMouseEvent,
): InteractionResult<boolean> {
  const activePointer = options.activePointer;
  if (activePointer === null || button === null) return success(false);
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return hit;
  if (hit.value?.ownerId === activePointer.ownerId) return success(false);
  const context = createCommandContext(options.focus, "pointer");
  if (!options.commands.hasPointerRoute("drag", button, activePointer.ownerId, context)) {
    return success(false);
  }
  const captured = options.pointer.capture(POINTER_ID, activePointer.targetId);
  return captured.ok ? captured : success(false);
}

function dispatchMouseCommand<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
): InteractionResult<CommandInvocation | null> {
  const { pointer, button } = prepared;
  const gesture = pointerCommandGesture(options, prepared);
  if (gesture === null) return success(null);
  const ownerId = pointerCommandOwner(prepared);
  const command = dispatchPointerCommand(
    options.commands,
    options.focus,
    gesture,
    button,
    ownerId,
    pointer,
  );
  if (!command.ok) return command;
  if (command.value === null) return command;
  const handler = invokeCommandSync(
    options.onCommand,
    command.value,
    options.onCommandAsync !== undefined,
  );
  return handler.ok ? command : handler;
}

async function dispatchMouseCommandAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
): Promise<InteractionResult<CommandInvocation | null>> {
  const { pointer, button } = prepared;
  const gesture = pointerCommandGesture(options, prepared);
  if (gesture === null) return success(null);
  const ownerId = pointerCommandOwner(prepared);
  const command = dispatchPointerCommand(
    options.commands,
    options.focus,
    gesture,
    button,
    ownerId,
    pointer,
  );
  if (!command.ok) return command;
  if (command.value === null) return command;
  const handler = await invokeCommandAsync(
    options.onCommandAsync ?? options.onCommand,
    command.value,
    options.lifecycle,
  );
  return handler.ok ? command : handler;
}

function pointerCommandGesture<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
): "activate" | "context" | "drag" | "scroll" | null {
  const { event, outcome, button } = prepared;
  const ownerId = pointerCommandOwner(prepared);
  if (
    (event.action === "press" || event.action === "move" || event.action === "release") &&
    button !== null &&
    ownerId !== null &&
    options.commands.hasPointerRoute(
      "drag",
      button,
      ownerId,
      createCommandContext(options.focus, "pointer"),
    )
  ) {
    return "drag";
  }
  if (!needsPointerCommand(event, outcome)) return null;
  return normalizedPointerCommandGesture(event, inputMouseButton(button));
}

function pointerCommandOwner(prepared: PreparedMouseEvent): bigint | null {
  if (
    prepared.activePointer !== null &&
    (prepared.event.action === "move" || prepared.event.action === "release")
  ) {
    return prepared.activePointer.ownerId;
  }
  return prepared.outcome.ownerId;
}

/** Cancel one active drag and emit its final semantic command when registered. */
export function dispatchPointerCancellation<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  lastPointerMetadata: PointerEventMetadata | null,
): InteractionResult<PointerOutcome> {
  const activePointer = options.activePointer;
  const cancelled = options.pointer.cancel(POINTER_ID);
  clearPointerCancellationState(options);
  if (!cancelled.ok) return cancelled;
  if (activePointer === null || cancelled.value.ownerId === null) return cancelled;
  const button = inputMouseButtonValue(activePointer.button);
  if (button === null) return cancelled;
  const pointer = cancellationMetadata(activePointer, lastPointerMetadata);
  const context = createCommandContext(options.focus, "pointer");
  if (!options.commands.hasPointerRoute("drag", button, cancelled.value.ownerId, context)) {
    return cancelled;
  }
  const command = dispatchPointerCommand(
    options.commands,
    options.focus,
    "drag",
    button,
    cancelled.value.ownerId,
    pointer,
  );
  if (!command.ok) return command;
  if (command.value === null) return cancelled;
  const handler = invokeCommandSync(
    options.onCommand,
    command.value,
    options.onCommandAsync !== undefined,
  );
  return handler.ok ? cancelled : failure(handler.error);
}

/** Cancel one active drag and await its final semantic command. */
export async function dispatchPointerCancellationAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  lastPointerMetadata: PointerEventMetadata | null,
): Promise<InteractionResult<PointerOutcome>> {
  const activePointer = options.activePointer;
  const cancelled = options.pointer.cancel(POINTER_ID);
  clearPointerCancellationState(options);
  if (!cancelled.ok) return cancelled;
  if (activePointer === null || cancelled.value.ownerId === null) return cancelled;
  const button = inputMouseButtonValue(activePointer.button);
  if (button === null) return cancelled;
  const pointer = cancellationMetadata(activePointer, lastPointerMetadata);
  const context = createCommandContext(options.focus, "pointer");
  if (!options.commands.hasPointerRoute("drag", button, cancelled.value.ownerId, context)) {
    return cancelled;
  }
  const command = dispatchPointerCommand(
    options.commands,
    options.focus,
    "drag",
    button,
    cancelled.value.ownerId,
    pointer,
  );
  if (!command.ok) return command;
  if (command.value === null) return cancelled;
  const handler = await invokeCommandAsync(
    options.onCommandAsync ?? options.onCommand,
    command.value,
    options.lifecycle,
  );
  return handler.ok ? cancelled : failure(handler.error);
}

function clearPointerCancellationState<Receipt>(options: MouseDispatchOptions<Receipt>): void {
  options.setActivePointer(null);
  options.setPointerMetadata(null);
  hoverOwners.get(options.pointer)?.reset();
  const queue = hoverMotionQueues.get(options.pointer);
  if (queue !== undefined) {
    queue.failure = null;
    queue.pending = null;
    if (!queue.running) retireHoverMotionQueue(options.pointer, queue);
  }
}

function commitHoverOwner(
  pointer: PointerRouter,
  ownerId: bigint | null,
): ReturnType<HoverOwnerTracker["commit"]> {
  const existing = hoverOwners.get(pointer);
  if (existing !== undefined) return existing.commit(ownerId);
  const tracker = new HoverOwnerTracker();
  hoverOwners.set(pointer, tracker);
  return tracker.commit(ownerId);
}

function cancellationMetadata(
  activePointer: ActivePointerState,
  lastPointerMetadata: PointerEventMetadata | null,
): PointerEventMetadata {
  if (lastPointerMetadata !== null) {
    return Object.freeze({ ...lastPointerMetadata, phase: "cancel" });
  }
  return Object.freeze({
    phase: "cancel",
    column: activePointer.column,
    row: activePointer.row,
    deltaColumn: 0,
    deltaRow: 0,
    modifiers: Object.freeze([]),
  });
}

function inputMouseButton(button: PointerButton): InputMouseEvent["button"] {
  if (button === null) return "none";
  return button === "auxiliary" ? "middle" : button;
}

function inputMouseButtonValue(button: InputMouseEvent["button"]): PointerButton {
  if (button === "none") return null;
  return button === "middle" ? "auxiliary" : button;
}

function dispatchMouseFallback<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  command: CommandInvocation | null,
): InteractionResult<boolean> {
  if (command !== null) return success(false);
  return invokeInputSync("mouse", options.onMouse, event, options.onMouseAsync !== undefined);
}

async function dispatchMouseFallbackAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
  command: CommandInvocation | null,
): Promise<InteractionResult<boolean>> {
  if (command !== null) return success(false);
  return invokeInputAsync(
    "mouse",
    options.onMouseAsync ?? options.onMouse,
    event,
    options.lifecycle,
  );
}

function completeMouseReceipt<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  prepared: PreparedMouseEvent,
  command: CommandInvocation | null,
  mouseHandled: boolean,
): InteractionResult<Receipt> {
  const { event, outcome } = prepared;
  return options.receipt(
    event,
    outcome.activated ||
      command !== null ||
      mouseHandled ||
      (outcome.event?.event.defaultPrevented ?? false),
    outcome.targetId,
    command,
    outcome,
  );
}
