import type { InputKeyEvent, InputModifier, InputMouseEvent } from "@sytui/host-node";
import type { TextInputController } from "@sytui/controllers";

import type { ComponentTestPointerInput, ComponentTestResult } from "./component-renderer-types.ts";
import { failure, inputError, success } from "./component-renderer-errors.ts";

export const MAX_COMPONENT_TEST_TEXT_LENGTH = 65_536;

export function checkedTextInput(value: unknown, operation: string): ComponentTestResult<string> {
  if (typeof value !== "string") {
    return failure(inputError(operation, ["text"], [typeof value], "send a bounded string value"));
  }
  if (value.length > MAX_COMPONENT_TEST_TEXT_LENGTH) {
    return failure(
      inputError(
        operation,
        [`text no longer than ${MAX_COMPONENT_TEST_TEXT_LENGTH} characters`],
        [`${value.length} characters`],
        "send a shorter text value",
      ),
    );
  }
  if (!isWellFormedUtf16(value)) {
    return failure(
      inputError(
        operation,
        ["well-formed UTF-16 text"],
        ["malformed UTF-16"],
        "send text without unpaired surrogate code units",
      ),
    );
  }
  return success(value);
}

export function pointerInput(
  input: ComponentTestPointerInput,
): ComponentTestResult<InputMouseEvent> {
  if (
    !Number.isSafeInteger(input.column) ||
    input.column < 0 ||
    !Number.isSafeInteger(input.row) ||
    input.row < 0
  ) {
    return failure(
      inputError(
        "user.pointer",
        ["non-negative integer cell coordinates"],
        [`${input.column},${input.row}`],
        "send final quantized pointer coordinates",
      ),
    );
  }
  const action = input.action ?? "release";
  const button = input.button ?? "primary";
  const delta = input.delta ?? 0;
  if (action === "wheel" && ![-1, 0, 1].includes(delta)) {
    return failure(
      inputError(
        "user.pointer",
        ["wheel delta -1, 0, or 1"],
        [String(delta)],
        "use a bounded wheel delta",
      ),
    );
  }
  return success({
    action,
    button,
    column: input.column,
    delta,
    modifiers: Object.freeze([...(input.modifiers ?? [])]),
    row: input.row,
    routeGeneration: "1",
    type: "mouse",
  });
}

export function parseKeyInput(
  input: string | Readonly<{ readonly key: string; readonly modifiers?: readonly InputModifier[] }>,
): ComponentTestResult<
  Readonly<{ readonly key: string; readonly modifiers: readonly InputModifier[] }>
> {
  if (typeof input !== "string") {
    if (input.key.length === 0)
      return failure(
        inputError("user.keyboard", ["a non-empty key"], ["empty"], "send a named key"),
      );
    return success(
      Object.freeze({ key: input.key, modifiers: Object.freeze([...(input.modifiers ?? [])]) }),
    );
  }
  const token = input.startsWith("{") && input.endsWith("}") ? input.slice(1, -1) : input;
  const parts = token.split("+");
  const key = parts.pop();
  if (key === undefined || key.length === 0)
    return failure(inputError("user.keyboard", ["a non-empty key"], [input], "send a named key"));
  if (parts.length > 3)
    return failure(
      inputError(
        "user.keyboard",
        ["at most three modifiers"],
        [input],
        "send a bounded key stroke",
      ),
    );
  const modifiers: InputModifier[] = [];
  for (const part of parts) {
    const modifier = keyModifier(part);
    if (modifier === null || modifiers.includes(modifier))
      return failure(
        inputError(
          "user.keyboard",
          ["supported unique modifiers"],
          [input],
          "use ctrl, alt, shift, or meta",
        ),
      );
    modifiers.push(modifier);
  }
  return success(Object.freeze({ key, modifiers: Object.freeze(modifiers) }));
}

function keyModifier(value: string): InputModifier | null {
  const normalized = value.toLowerCase();
  if (normalized === "ctrl" || normalized === "control") return "ctrl";
  if (normalized === "alt" || normalized === "option") return "alt";
  if (normalized === "shift") return "shift";
  if (normalized === "meta" || normalized === "command") return "meta";
  return null;
}

export function inputControllerKey(
  event: InputKeyEvent,
  multiline: boolean,
): Parameters<TextInputController["dispatch"]>[0] | null {
  if (event.eventType === "release") return null;
  const modifiers = event.modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier));
  if (event.text !== undefined && event.text.length > 0) return null;
  const key = controllerKey(
    modifiers.includes("control")
      ? (event.baseLayoutKey ?? event.shiftedKey ?? event.key)
      : (event.shiftedKey ?? event.key),
  );
  if (key === "Enter" && multiline && onlyShift(modifiers)) {
    return { kind: "command", commandId: "input.insert", text: "\n" };
  }
  if (!supportedControllerKey(key, modifiers)) return null;
  return { kind: "keyboard", key, modifiers };
}

function supportedControllerKey(
  key: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[],
): boolean {
  if (modifiers.some((modifier) => !CONTROLLER_MODIFIERS.has(modifier))) return false;
  const lower = key.toLowerCase();
  if (key === "Enter") return false;
  if (CONTROLLER_EDIT_KEYS.has(key)) return true;
  if (CONTROL_EDIT_KEYS.has(lower) && modifiers.includes("control")) {
    return !modifiers.includes("alt") && !modifiers.includes("meta");
  }
  if (lower === "y") return modifiers.includes("control");
  if (lower === "z") return modifiers.includes("control") || modifiers.includes("meta");
  if (lower === "a" && (modifiers.includes("meta") || modifiers.includes("control"))) {
    return true;
  }
  return (
    isPrintableControllerKey(key) &&
    !modifiers.includes("control") &&
    !modifiers.includes("alt") &&
    !modifiers.includes("meta")
  );
}

function onlyShift(modifiers: readonly ("alt" | "control" | "meta" | "shift")[]): boolean {
  return modifiers.length === 0 || (modifiers.length === 1 && modifiers[0] === "shift");
}

function controllerKey(key: string): string {
  return CONTROLLER_KEY_ALIASES[key] ?? CONTROLLER_KEY_ALIASES[key.toLowerCase()] ?? key;
}

const CONTROLLER_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  Backspace: "Backspace",
  Delete: "Delete",
  End: "End",
  Home: "Home",
  Enter: "Enter",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  home: "Home",
  kp_delete: "Delete",
  "kp-delete": "Delete",
  kp_end: "End",
  "kp-end": "End",
  kp_home: "Home",
  "kp-home": "Home",
  kp_left: "ArrowLeft",
  "kp-left": "ArrowLeft",
  kp_right: "ArrowRight",
  "kp-right": "ArrowRight",
  kp_up: "ArrowUp",
  "kp-up": "ArrowUp",
  kp_down: "ArrowDown",
  "kp-down": "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
  return: "Enter",
});

const CONTROLLER_EDIT_KEYS: ReadonlySet<string> = new Set<string>([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Backspace",
  "Delete",
  "End",
  "Home",
]);

const CONTROL_EDIT_KEYS: ReadonlySet<string> = new Set<string>([
  "a",
  "b",
  "d",
  "e",
  "f",
  "h",
  "k",
  "u",
  "w",
]);

const CONTROLLER_MODIFIERS: ReadonlySet<"alt" | "control" | "meta" | "shift"> = new Set<
  "alt" | "control" | "meta" | "shift"
>(["alt", "control", "meta", "shift"]);

function isPrintableControllerKey(value: string): boolean {
  if (value.length === 0 || !isWellFormedUtf16(value)) return false;
  let hasNonAscii = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
    if (codePoint > 0x7f) hasNonAscii = true;
  }
  return value.length === 1 || hasNonAscii;
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}
