import {
  MAX_CONTROL_FRAME_BYTES,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { hasControl, isObject, oneLineJson } from "../_shared/wire-values.ts";

/** A frame per token at the largest output limits (128k tokens) must fit, with room to spare. */
export const MAX_STREAM_BYTES = 128 * 1_048_576;
export const MAX_HEADER_BYTES = 64 * 1_024;
export const MAX_PAYLOAD_BYTES = MAX_CONTROL_FRAME_BYTES - 1;
export const MAX_FRAME_BYTES = MAX_HEADER_BYTES + MAX_PAYLOAD_BYTES + 16;
export const MAX_EVENTS = 524_288;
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

export function ownData(selection: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(selection, key);
  if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
    throw new TypeError("provider selection must contain data values");
  }
  return descriptor.value;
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
