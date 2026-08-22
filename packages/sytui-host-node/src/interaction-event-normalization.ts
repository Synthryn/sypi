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
