import { segmentUnicode } from "@sytui/core";
import type {
  InputModifier,
  InputParserErrorCode,
  InputParserEvent,
  InputParserSignal,
  InputParserStringKind,
} from "@sytui/host-node";
import type { UIActionError } from "@sytui/jsx";

import {
  MAX_SHELL_INPUT_CODE_POINTS,
  type FocusTraversalDirection,
  type ShellInput,
  type ShellTarget,
} from "./shell-state.js";

export function appendInputText(current: string, incoming: string): string | null {
  const next = `${current}${incoming}`;
  const codePoints = Array.from(next);
  if (codePoints.length > MAX_SHELL_INPUT_CODE_POINTS) return null;
  return next;
}

export function removeLastGrapheme(value: string): string {
  const segmented = segmentUnicode({ text: value });
  if (!segmented.ok) return removeLastCodePoint(value);
  const last = segmented.value.clusters.at(-1);
  return last === undefined ? "" : value.slice(0, last.sourceStart);
}

function removeLastCodePoint(value: string): string {
  const codePoints = Array.from(value);
  codePoints.pop();
  return codePoints.join("");
}

export function normalizeActionInput(input: ShellInput): ShellInput {
  if (input.kind !== "keyboard" || input.key === undefined) return input;
  return { ...input, key: normalizeKey(input.key) };
}

export function isTextInputTarget(target: ShellTarget): target is "search" | "dialog" {
  return target === "search" || target === "dialog";
}

export function isTextInputKey(
  input: ShellInput,
): input is Extract<ShellInput, { kind: "keyboard" }> & { readonly key: string } {
  return (
    input.kind === "keyboard" &&
    typeof input.key === "string" &&
    input.key.length === 1 &&
    (input.modifiers ?? []).every((modifier) => modifier === "shift")
  );
}

export function focusTraversalDirection(input: ShellInput): FocusTraversalDirection | null {
  if (input.kind !== "keyboard") return null;
  if (input.key === "tab") return "next";
  if (input.key === "backtab") return "previous";
  return null;
}

export function normalizeParserEvent(event: unknown): InputParserEvent | null {
  if (!isInputParserEvent(event)) return null;
  if (event.type === "key") {
    return Object.freeze({ ...event, key: normalizeKey(event.key) });
  }
  return event;
}

export function invalidParserEventError(event: unknown): UIActionError {
  const type = isRecord(event) && typeof event.type === "string" ? event.type : typeof event;
  return {
    code: "action-invalid-input",
    operation: "shell.input",
    expected: ["a complete normalized terminal input event"],
    received: [type],
    remedy: "send a parser event with its required fields",
    redacted: true,
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isInputParserEvent(value: unknown): value is InputParserEvent {
  if (!isRecord(value) || typeof value.routeGeneration !== "string") return false;
  switch (value.type) {
    case "key":
      return isKeyEvent(value);
    case "text":
    case "paste":
      return isTextEvent(value);
    case "mouse":
      return isMouseEvent(value);
    case "focus":
      return isFocusEvent(value);
    case "reply":
      return isReplyEvent(value);
    case "control":
      return isControlEvent(value);
    case "resize":
      return isResizeEvent(value);
    case "signal":
      return isSignalEvent(value);
    case "eof":
      return true;
    case "error":
      return isErrorEvent(value);
    default:
      return false;
  }
}

function isKeyEvent(value: Readonly<Record<string, unknown>>): boolean {
  return typeof value.key === "string" && isModifierArray(value.modifiers);
}

function isTextEvent(value: Readonly<Record<string, unknown>>): boolean {
  return typeof value.text === "string";
}

function isMouseEvent(value: Readonly<Record<string, unknown>>): boolean {
  return (
    isMouseAction(value.action) &&
    isMouseButton(value.button) &&
    isSafeInteger(value.column) &&
    isSafeInteger(value.row) &&
    isMouseDelta(value.delta) &&
    isModifierArray(value.modifiers)
  );
}

function isFocusEvent(value: Readonly<Record<string, unknown>>): boolean {
  return typeof value.focused === "boolean";
}

function isReplyEvent(value: Readonly<Record<string, unknown>>): boolean {
  return (
    isReplyKind(value.kind) &&
    typeof value.command === "string" &&
    typeof value.payload === "string"
  );
}

function isControlEvent(value: Readonly<Record<string, unknown>>): boolean {
  return (
    isControlKind(value.kind) &&
    typeof value.command === "string" &&
    typeof value.recognized === "boolean"
  );
}

function isResizeEvent(value: Readonly<Record<string, unknown>>): boolean {
  return isSafeInteger(value.columns) && isSafeInteger(value.rows);
}

function isSignalEvent(value: Readonly<Record<string, unknown>>): boolean {
  return isParserSignal(value.signal);
}

function isErrorEvent(value: Readonly<Record<string, unknown>>): boolean {
  return (
    isParserErrorCode(value.code) &&
    isErrorClass(value.class) &&
    isTerminalOutcome(value.terminalOutcome) &&
    isRetryability(value.retryability) &&
    isStringArray(value.expected) &&
    isStringArray(value.received) &&
    typeof value.remedy === "string"
  );
}

function isModifierArray(value: unknown): value is readonly InputModifier[] {
  return Array.isArray(value) && value.every(isInputModifier);
}

function isInputModifier(value: unknown): value is InputModifier {
  return value === "shift" || value === "alt" || value === "ctrl" || value === "meta";
}

function isMouseAction(value: unknown): value is "press" | "release" | "move" | "wheel" {
  return value === "press" || value === "release" || value === "move" || value === "wheel";
}

function isMouseButton(value: unknown): value is "none" | "primary" | "middle" | "secondary" {
  return value === "none" || value === "primary" || value === "middle" || value === "secondary";
}

function isMouseDelta(value: unknown): value is -1 | 0 | 1 {
  return value === -1 || value === 0 || value === 1;
}

function isReplyKind(value: unknown): value is InputParserStringKind | "csi" | "ss3" {
  return (
    value === "osc" || value === "dcs" || value === "apc" || value === "csi" || value === "ss3"
  );
}

function isControlKind(value: unknown): value is "csi" | "ss3" | InputParserStringKind | "c0" {
  return isReplyKind(value) || value === "c0";
}

function isParserSignal(value: unknown): value is InputParserSignal {
  return (
    value === "interrupt" ||
    value === "terminate" ||
    value === "quit" ||
    value === "hangup" ||
    value === "suspend" ||
    value === "window-change"
  );
}

function isParserErrorCode(value: unknown): value is InputParserErrorCode {
  return (
    value === "SYTUI_INPUT_INVALID_TIMESTAMP" ||
    value === "SYTUI_INPUT_MALFORMED_UTF8" ||
    value === "SYTUI_INPUT_MALFORMED_CONTROL" ||
    value === "SYTUI_INPUT_SEQUENCE_TIMEOUT" ||
    value === "SYTUI_INPUT_LIMIT_EXCEEDED" ||
    value === "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED" ||
    value === "SYTUI_INPUT_TRUNCATED"
  );
}

function isErrorClass(
  value: unknown,
): value is "invalid-input" | "resource-limit" | "stale-generation" {
  return value === "invalid-input" || value === "resource-limit" || value === "stale-generation";
}

function isTerminalOutcome(value: unknown): value is "rejected" | "unavailable" {
  return value === "rejected" || value === "unavailable";
}

function isRetryability(value: unknown): value is "after-correction" | "never" {
  return value === "after-correction" || value === "never";
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function normalizeKey(key: string): string {
  const aliases: Readonly<Record<string, string>> = {
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    Backspace: "backspace",
    Backtab: "backtab",
    Delete: "delete",
    End: "end",
    Enter: "enter",
    Escape: "escape",
    Home: "home",
    Insert: "insert",
    PageDown: "pagedown",
    PageUp: "pageup",
    Space: "space",
    Tab: "tab",
  };
  return aliases[key] ?? key;
}
