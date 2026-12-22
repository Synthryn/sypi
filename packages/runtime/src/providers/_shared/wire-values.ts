import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { reflectsSelectedCredential } from "./safe-progress.ts";

export function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

/** The control parser reads one LF-delimited value, so line breaks between tokens become spaces. */
export function oneLineJson(value: string): string {
  let quoted = false;
  let escaped = false;
  let result = "";
  for (const character of value) {
    if (quoted) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') {
      quoted = true;
      result += character;
    } else {
      result += character === "\n" || character === "\r" ? " " : character;
    }
  }
  return result;
}

export function payloadReflectsCredential(
  value: ControlValue | undefined,
  apiKey: string,
): boolean {
  if (typeof value === "string") return reflectsSelectedCredential(value, apiKey);
  if (Array.isArray(value)) return value.some((entry) => payloadReflectsCredential(entry, apiKey));
  if (isObject(value)) {
    return Object.entries(value).some(
      ([key, entry]) =>
        reflectsSelectedCredential(key, apiKey) || payloadReflectsCredential(entry, apiKey),
    );
  }
  return false;
}
