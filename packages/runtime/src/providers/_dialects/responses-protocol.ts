import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import type { ItemIdentity } from "./responses.ts";

export const ENCRYPTED_REASONING = "reasoning.encrypted_content";
export const MAX_STREAM_BYTES = 4 * 1_048_576;
export const MAX_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES;
export const MAX_EVENTS = 4096;
export const MAX_OUTPUT_ITEMS = 256;
export const MAX_TEXT_BYTES = 1_048_576;
export const MAX_ARGUMENT_BYTES = 1_048_576;

export class ResponsesProtocolError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export function protocolError(reason: string): never {
  throw new ResponsesProtocolError(reason);
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function text(value: unknown, label: string, max = 256): string {
  let hasControl = false;
  if (typeof value === "string") {
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      if (code < 0x20 || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
  }
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value ||
    hasControl
  ) {
    throw new TypeError(`${label} must be a non-empty bounded string`);
  }
  return value;
}

export function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asText(value: ControlValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function requiredText(
  value: ControlValue | undefined,
  reason = "malformed-identity",
): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) protocolError(reason);
  return value;
}

export function bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function identity(value: ControlValue | undefined): ItemIdentity {
  if (!isObject(value)) protocolError("malformed-output-item");
  const id = requiredText(value["id"]);
  const type = requiredText(value["type"]);
  if (type !== "function_call") return Object.freeze({ id, type });
  return Object.freeze({
    id,
    type,
    callId: requiredText(value["call_id"]),
    name: requiredText(value["name"]),
    initialArguments:
      typeof value["arguments"] === "string"
        ? value["arguments"]
        : protocolError("malformed-tool-arguments"),
  });
}
