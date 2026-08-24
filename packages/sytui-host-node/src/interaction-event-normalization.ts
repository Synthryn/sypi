import type {
  InteractionInput,
  InteractionResult,
  KeyModifier,
  PointerEventMetadata,
} from "@sytui/core";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type { InputKeyEvent, InputMouseEvent, InputTextEvent } from "./index.ts";

interface PointerPosition {
  readonly column: number;
  readonly row: number;
}

export function pointerMetadata(
  event: InputMouseEvent,
  wheelDelta: number,
  previousPosition?: PointerPosition,
): PointerEventMetadata {
  const modifiers: KeyModifier[] = event.modifiers.map((modifier) =>
    modifier === "ctrl" ? "control" : modifier,
  );
  return Object.freeze({
    phase: event.action,
    column: event.column,
    row: event.row,
    deltaColumn:
      event.action === "wheel" || previousPosition === undefined
        ? 0
        : event.column - previousPosition.column,
    deltaRow:
      event.action === "wheel"
        ? wheelDelta
        : previousPosition === undefined
          ? 0
          : event.row - previousPosition.row,
    modifiers: Object.freeze(modifiers),
  });
}

export function pointerInput(
  event: InputMouseEvent,
  pointer: PointerEventMetadata,
): Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }> {
  const button =
    event.button === "none" ? null : event.button === "middle" ? "auxiliary" : event.button;
  return event.action === "wheel"
    ? {
        kind: "wheel",
        pointerId: 0,
        column: event.column,
        row: event.row,
        deltaColumn: 0,
        deltaRow: pointer.deltaRow,
        modifiers: pointer.modifiers,
      }
    : {
        kind: "pointer",
        pointerId: 0,
        phase: event.action,
        column: event.column,
        row: event.row,
        gesture: normalizedPointerGesture(event),
        button,
        modifiers: pointer.modifiers,
      };
}

export function normalizedPointerGesture(event: InputMouseEvent): "activate" | "context" | "drag" {
  if (event.action === "move") return "drag";
  return event.button === "secondary" ? "context" : "activate";
}

export function normalizedPointerCommandGesture(
  event: InputMouseEvent,
): "activate" | "context" | "drag" | "scroll" {
  if (event.action === "wheel") return "scroll";
  if (event.action === "move") return "drag";
  return event.button === "secondary" ? "context" : "activate";
}

export function isSinglePrintable(text: string): boolean {
  const codePoints = Array.from(text);
  const codePoint = codePoints[0]?.codePointAt(0);
  return (
    codePoints.length === 1 && codePoint !== undefined && codePoint >= 0x20 && codePoint !== 0x7f
  );
}

export function printableKeyEvent(event: InputTextEvent): InputKeyEvent {
  return Object.freeze({
    type: "key",
    key: event.text,
    modifiers: Object.freeze([]),
    routeGeneration: event.routeGeneration,
  });
}

export function keyboardInput(
  key: string,
  modifiers: InputKeyEvent["modifiers"],
): Extract<InteractionInput, { readonly kind: "keyboard" }> {
  return {
    kind: "keyboard",
    sequence: [
      {
        key,
        modifiers: modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier)),
      },
    ],
  };
}

export function dispatchKeyboardWithBaseLayout<Value>(
  event: InputKeyEvent,
  dispatch: (key: string) => InteractionResult<Value>,
  hasCommand: (value: Value) => boolean,
): InteractionResult<Value> {
  const primary = dispatch(event.key);
  if (
    !primary.ok ||
    hasCommand(primary.value) ||
    event.baseLayoutKey === undefined ||
    event.baseLayoutKey === event.key
  ) {
    return primary;
  }
  const fallback = dispatch(event.baseLayoutKey);
  return !fallback.ok || hasCommand(fallback.value) ? fallback : primary;
}

export function isFocusedTextInput(
  artifacts: InputInteractionArtifactSnapshot | null,
  focusedNodeId: bigint | null,
): boolean {
  if (focusedNodeId === null || artifacts === null) return false;
  const focused = artifacts.accessibility.nodes.find(
    (node) => node.id === focusedNodeId.toString(10),
  );
  return focused?.role === "textbox";
}
