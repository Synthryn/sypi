import type { ControlObject, ControlValue } from "./session-contract.ts";

export function oneOf<const T extends string>(list: readonly T[], value: unknown): value is T {
  const members: readonly unknown[] = list;
  return members.includes(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isControlObject(value: ControlValue | undefined): value is ControlObject {
  return isRecord(value);
}

/** JSON text that must hold an object; invalid JSON or any other value throws naming `what`. */
export function parseJsonObject(text: string, what: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SyntaxError(`${what} is not valid JSON`);
  }
  if (!isRecord(value)) throw new TypeError(`${what} must be a JSON object`);
  return value;
}
