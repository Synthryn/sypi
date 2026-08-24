import {
  type InteractionInput,
  type InteractionResult,
  type PointerOutcome,
  type PointerRouter,
} from "@sytui/core";
import type {
  InputMouseEvent,
  InputMouseButton,
  InputPointerDevice,
} from "./input-parser-types.ts";

export interface ActivePointerState {
  readonly routeGeneration: string;
  readonly button: InputMouseButton;
  /** Host-assigned contact identity; legacy mouse events default to zero. */
  readonly pointerId: number;
  /** Physical source; legacy mouse events default to `mouse`. */
  readonly device: InputPointerDevice;
  readonly column: number;
  readonly row: number;
  readonly targetId: bigint;
  readonly ownerId: bigint;
}

/** A second contact cannot replace the one currently owned by the host. */
export const ACTIVE_POINTER_ERROR = Object.freeze({
  code: "interaction-pointer-invalid",
  operation: "interaction.pointer.press",
  expected: Object.freeze(["one active pointer contact at a time"]),
  received: Object.freeze(["a second pointer press while a contact is active"]),
  remedy: "release or cancel the active pointer before pressing another contact",
  severity: "error",
  redacted: true,
} as const);

function pointerDevice(event: InputMouseEvent): InputPointerDevice {
  return event.device ?? "mouse";
}

export function hasActivePointerForRoute(
  activePointer: ActivePointerState | null,
  event: InputMouseEvent,
): boolean {
  return (
    activePointer !== null &&
    activePointer.routeGeneration === event.routeGeneration &&
    activePointer.pointerId === (event.pointerId ?? 0) &&
    activePointer.device === pointerDevice(event) &&
    (activePointer.button === event.button || event.button === "none")
  );
}

export function dispatchPointerLifecycle(
  pointer: PointerRouter,
  input: Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }>,
): InteractionResult<PointerOutcome> {
  if (input.kind === "wheel") return pointer.wheel(input);
  if (input.phase === "press") return pointer.press(input);
  if (input.phase === "release") return pointer.release(input);
  if (input.phase === "cancel") return pointer.cancel(input.pointerId);
  return pointer.move(input);
}

export function nextActivePointerState(
  event: InputMouseEvent,
  outcome: PointerOutcome,
  activePointer: ActivePointerState | null,
): ActivePointerState | null {
  if (event.action === "press") {
    if (activePointer !== null) return activePointer;
    return outcome.targetId === null || outcome.ownerId === null
      ? null
      : Object.freeze({
          routeGeneration: event.routeGeneration,
          button: event.button,
          pointerId: event.pointerId ?? 0,
          device: pointerDevice(event),
          column: event.column,
          row: event.row,
          targetId: outcome.targetId,
          ownerId: outcome.ownerId,
        });
  }
  if (
    event.action === "move" &&
    activePointer !== null &&
    hasActivePointerForRoute(activePointer, event)
  ) {
    return Object.freeze({ ...activePointer, column: event.column, row: event.row });
  }
  if (event.action === "release" || event.action === "cancel") {
    return activePointer !== null && !hasActivePointerForRoute(activePointer, event)
      ? activePointer
      : null;
  }
  return activePointer;
}

export function needsPointerCommand(event: InputMouseEvent, outcome: PointerOutcome): boolean {
  return event.action === "wheel" || event.action === "move" || outcome.activated;
}
