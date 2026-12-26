import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlValue,
} from "../../../../protocol/src/session-contract.ts";
import { isObject } from "../_shared/wire-values.ts";
import type { ItemIdentity } from "./responses.ts";

export const ENCRYPTED_REASONING = "reasoning.encrypted_content";
/** A frame per token at the largest output limits (128k tokens) must fit, with room to spare. */
export const MAX_STREAM_BYTES = 128 * 1_048_576;
export const MAX_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES;
export const MAX_EVENTS = 524_288;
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

export function requiredText(
  value: ControlValue | undefined,
  reason = "malformed-identity",
): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) protocolError(reason);
  return value;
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
