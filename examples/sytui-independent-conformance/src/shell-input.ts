import { segmentUnicode } from "@sytui/core";
import type { InputParserEvent } from "@sytui/host-node";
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
  if (!isRecord(event) || typeof event.type !== "string") return null;
  if (typeof event.routeGeneration !== "string") return null;
  if (!PARSER_EVENT_TYPES.has(event.type as InputParserEvent["type"])) return null;
  if (event.type === "key" && typeof event.key === "string") {
    return asParserEvent(Object.freeze({ ...event, key: normalizeKey(event.key) }));
  }
  return asParserEvent(event);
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

function asParserEvent(event: Readonly<Record<string, unknown>>): InputParserEvent {
  return event as unknown as InputParserEvent;
}

const PARSER_EVENT_TYPES: ReadonlySet<InputParserEvent["type"]> = new Set([
  "key",
  "text",
  "paste",
  "mouse",
  "focus",
  "reply",
  "control",
  "resize",
  "signal",
  "eof",
  "error",
]);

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
