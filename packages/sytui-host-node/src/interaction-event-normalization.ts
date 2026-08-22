import type { InteractionInput, InteractionResult } from "@sytui/core";
import type { InputInteractionArtifactSnapshot } from "./interaction-artifacts.ts";
import type { InputKeyEvent, InputMouseEvent, InputTextEvent } from "./index.ts";

export function normalizedPointerGesture(event: InputMouseEvent): "activate" | "context" | "drag" {
  if (event.action === "move") return "drag";
  return event.button === "secondary" ? "context" : "activate";
}

export function normalizedPointerCommandGesture(
  event: InputMouseEvent,
): "activate" | "context" | "scroll" {
  if (event.action === "wheel") return "scroll";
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
