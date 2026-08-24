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
  wheelDeltaColumn: number = event.deltaColumn ?? 0,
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
      event.action === "wheel"
        ? wheelDeltaColumn
        : previousPosition === undefined
          ? 0
          : event.column - previousPosition.column,
    deltaRow:
      event.action === "wheel"
        ? wheelDelta
        : previousPosition === undefined
          ? 0
          : event.row - previousPosition.row,
    modifiers: Object.freeze(modifiers),
    ...(event.pointerId === undefined ? {} : { pointerId: event.pointerId }),
    ...(event.device === undefined ? {} : { device: event.device }),
    ...(event.isPrimary === undefined ? {} : { isPrimary: event.isPrimary }),
    ...(event.contactCount === undefined ? {} : { contactCount: event.contactCount }),
    ...(event.contactPolicy === undefined ? {} : { contactPolicy: event.contactPolicy }),
  });
}

export function pointerInput(
  event: InputMouseEvent,
  pointer: PointerEventMetadata,
  activeButton?: InputMouseEvent["button"],
): Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }> {
  const button = normalizedInputButton(event, activeButton);
  return event.action === "wheel"
    ? {
        kind: "wheel",
        pointerId: event.pointerId ?? 0,
        column: event.column,
        row: event.row,
        deltaColumn: pointer.deltaColumn,
        deltaRow: pointer.deltaRow,
        modifiers: pointer.modifiers,
      }
    : {
        kind: "pointer",
        pointerId: event.pointerId ?? 0,
        phase: event.action,
        column: event.column,
        row: event.row,
        gesture: normalizedPointerGesture(event, button),
        button: button === "none" ? null : button === "middle" ? "auxiliary" : button,
        modifiers: pointer.modifiers,
      };
}

export function normalizedPointerGesture(
  event: InputMouseEvent,
  button = normalizedInputButton(event),
): "activate" | "context" | "drag" {
  if (event.action === "move") return "drag";
  return button === "secondary" ? "context" : "activate";
}

export function normalizedPointerCommandGesture(
  event: InputMouseEvent,
  activeButton?: InputMouseEvent["button"],
): "activate" | "context" | "drag" | "scroll" {
  if (event.action === "wheel") return "scroll";
  if (event.action === "move") return "drag";
  return normalizedPointerGesture(event, normalizedInputButton(event, activeButton));
}

/** Some terminals report motion/release with button 3; keep an active drag coherent. */
function normalizedInputButton(
  event: InputMouseEvent,
  activeButton?: InputMouseEvent["button"],
): InputMouseEvent["button"] {
  return event.button === "none" && activeButton !== undefined && event.action !== "press"
    ? activeButton
    : event.button;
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
