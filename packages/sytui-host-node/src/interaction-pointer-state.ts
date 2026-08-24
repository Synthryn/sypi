import {
  type InteractionInput,
  type InteractionResult,
  type PointerOutcome,
  type PointerRouter,
} from "@sytui/core";
import type { InputMouseEvent, InputMouseButton } from "./input-parser-types.ts";

export interface ActivePointerState {
  readonly routeGeneration: string;
  readonly button: InputMouseButton;
  /** Host-assigned contact identity; legacy mouse events default to zero. */
  readonly pointerId?: number;
  readonly column: number;
  readonly row: number;
  readonly targetId: bigint;
  readonly ownerId: bigint;
}

export function hasActivePointerForRoute(
  activePointer: ActivePointerState | null,
  event: InputMouseEvent,
): boolean {
  return (
    activePointer !== null &&
    activePointer.routeGeneration === event.routeGeneration &&
    (activePointer.pointerId ?? 0) === (event.pointerId ?? 0) &&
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
    return outcome.targetId === null || outcome.ownerId === null
      ? null
      : Object.freeze({
          routeGeneration: event.routeGeneration,
          button: event.button,
          pointerId: event.pointerId ?? 0,
          column: event.column,
          row: event.row,
          targetId: outcome.targetId,
          ownerId: outcome.ownerId,
        });
  }
  if (event.action === "move" && activePointer !== null) {
    return Object.freeze({ ...activePointer, column: event.column, row: event.row });
  }
  return event.action === "release" || event.action === "cancel" ? null : activePointer;
}

export function needsPointerCommand(event: InputMouseEvent, outcome: PointerOutcome): boolean {
  return event.action === "wheel" || event.action === "move" || outcome.activated;
}
