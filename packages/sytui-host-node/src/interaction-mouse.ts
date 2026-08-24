import type {
  CommandInvocation,
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTestResult,
  HitTester,
  InteractionResult,
  PointerButton,
  PointerEventMetadata,
  PointerOutcome,
  PointerRouter,
} from "@sytui/core";
import type { InputMouseEvent } from "./input-parser-types.ts";
import {
  normalizedPointerCommandGesture,
  pointerInput,
  pointerMetadata,
} from "./interaction-event-normalization.ts";
import {
  invokeCommandAsync,
  invokeCommandSync,
  invokeInputAsync,
  invokeInputSync,
} from "./interaction-handlers.ts";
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

interface HoverState {
  readonly column: number;
  readonly ownerId: bigint | null;
  readonly row: number;
  readonly routeGeneration: string;
}

/**
 * Bare motion is not a pointer lifecycle transition, so keep its last owner
 * beside the host's pointer router rather than arming a drag in the core
 * router. The weak key makes the state host-scoped without retaining closed
 * interaction hosts.
 */
const hoverStates = new WeakMap<PointerRouter, HoverState>();

type InputMouseHandlerResult = boolean | void;
type InputMouseHandler = (event: InputMouseEvent) => InputMouseHandlerResult;
type InputAsyncMouseHandler = (
  event: InputMouseEvent,
) => InputMouseHandlerResult | Promise<InputMouseHandlerResult>;
type InputCommandHandler = (invocation: CommandInvocation) => undefined;
type InputAsyncCommandHandler = (invocation: CommandInvocation) => undefined | Promise<void>;

export interface MouseDispatchOptions<Receipt> {
  readonly activePointer: ActivePointerState | null;
  readonly commands: CommandRegistry;
  readonly dispatcher: EventDispatcher;
  readonly focus: FocusManager;
  readonly hitTester: HitTester;
  readonly pointerTargetAllowed: (targetId: bigint, ownerId: bigint) => boolean;
  readonly onCommand: InputCommandHandler | undefined;
  readonly onCommandAsync: InputAsyncCommandHandler | undefined;
  readonly onMouse: InputMouseHandler | undefined;
  readonly onMouseAsync: InputAsyncMouseHandler | undefined;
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
  if (isIgnoredMove(options.activePointer, event)) {
    return dispatchBareHoverAsync(options, event);
  }
  if (event.action === "wheel" && wheelDelta === 0 && wheelDeltaColumn === 0) {
    return options.receipt(event, false, null, null, null);
  }
  const prepared = prepareMouseEvent(options, event, wheelDelta, wheelDeltaColumn);
  if (!prepared.ok) return prepared;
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
  const previous = hoverStates.get(options.pointer);
  const changed = previous?.ownerId !== nextOwnerId;
  hoverStates.set(
    options.pointer,
    Object.freeze({
      column: event.column,
      ownerId: nextOwnerId,
      row: event.row,
      routeGeneration: event.routeGeneration,
    }),
  );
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

async function dispatchBareHoverAsync<Receipt>(
  options: MouseDispatchOptions<Receipt>,
  event: InputMouseEvent,
): Promise<InteractionResult<Receipt>> {
  const hit = options.hitTester.hitTest(event.column, event.row);
  if (!hit.ok) return failure(hit.error);
  const target = hoverTarget(options, hit.value);
  const nextOwnerId = target?.ownerId ?? null;
  const previous = hoverStates.get(options.pointer);
  const changed = previous?.ownerId !== nextOwnerId;
  hoverStates.set(
    options.pointer,
    Object.freeze({
      column: event.column,
      ownerId: nextOwnerId,
      row: event.row,
      routeGeneration: event.routeGeneration,
    }),
  );
  const pointer: PointerOutcome = Object.freeze({
    activated: false,
    cancelled: false,
    captured: false,
    event: null,
    ownerId: nextOwnerId,
    targetId: target?.targetId ?? null,
  });
  const fallback = await invokeInputAsync("mouse", options.onMouseAsync ?? options.onMouse, event);
  if (!fallback.ok) return fallback;
  return options.receipt(event, changed || fallback.value, target?.targetId ?? null, null, pointer);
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
    hoverStates.set(
      options.pointer,
      Object.freeze({
        column: event.column,
        ownerId: outcome.value.ownerId,
        row: event.row,
        routeGeneration: event.routeGeneration,
      }),
    );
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
  );
  return handler.ok ? cancelled : failure(handler.error);
}

function clearPointerCancellationState<Receipt>(options: MouseDispatchOptions<Receipt>): void {
  options.setActivePointer(null);
  options.setPointerMetadata(null);
  const previousHover = hoverStates.get(options.pointer);
  hoverStates.set(
    options.pointer,
    Object.freeze({
      column: previousHover?.column ?? 0,
      ownerId: null,
      row: previousHover?.row ?? 0,
      routeGeneration: previousHover?.routeGeneration ?? "",
    }),
  );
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
  return invokeInputAsync("mouse", options.onMouseAsync ?? options.onMouse, event);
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
