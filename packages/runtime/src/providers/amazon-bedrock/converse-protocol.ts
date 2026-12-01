import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";

export const MAX_STREAM_BYTES = 4 * 1_048_576;
export const MAX_HEADER_BYTES = 64 * 1_024;
export const MAX_PAYLOAD_BYTES = MAX_CONTROL_FRAME_BYTES - 1;
export const MAX_FRAME_BYTES = MAX_HEADER_BYTES + MAX_PAYLOAD_BYTES + 16;
export const MAX_EVENTS = 4_096;
export const MAX_CONTENT_BLOCKS = 256;
export const MAX_TEXT_BYTES = 1_048_576;
export const MAX_TOOL_INPUT_BYTES = MAX_CONTROL_FRAME_BYTES - 1;
export const MAX_REGION_LENGTH = 64;
export const MAX_MODEL_LENGTH = 512;

export class BedrockProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export function protocolError(reason: string): never {
  throw new BedrockProtocolError(reason);
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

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

export function text(value: unknown, label: string, max = 256): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    hasControl(value)
  ) {
    throw new TypeError(`${label} must be a non-empty bounded string`);
  }
  return value;
}

export function ownData(selection: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(selection, key);
  if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
    throw new TypeError("provider selection must contain data values");
  }
  return descriptor.value;
}

export function freezeTree<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

export function bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function oneLineJson(value: string): string {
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

export function parseJsonObject(source: string, reason: string): ControlObject {
  let parsed: ControlValue;
  try {
    parsed = parseControlFrame(new TextEncoder().encode(`${oneLineJson(source)}\n`)).value;
  } catch {
    protocolError(reason);
  }
  if (!isObject(parsed)) protocolError(reason);
  return parsed;
}

export function requiredText(value: ControlValue | undefined, reason: string, max = 256): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max || hasControl(value)) {
    protocolError(reason);
  }
  return value;
}

export function payloadObject(value: ControlValue | undefined, reason: string): ControlObject {
  if (!isObject(value)) protocolError(reason);
  return value;
}

export function boundedIndex(value: ControlValue | undefined): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value >= MAX_CONTENT_BLOCKS
  ) {
    protocolError("invalid-content-block-index");
  }
  return value;
}

export function asString(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}
