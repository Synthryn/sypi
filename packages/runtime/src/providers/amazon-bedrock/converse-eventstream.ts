import { Buffer } from "node:buffer";
import { crc32 } from "node:zlib";
import type { ControlObject, ControlValue } from "../../../../protocol/src/session-contract.ts";
import { reflectsSelectedCredential } from "../_shared/safe-progress.ts";
import { freezeTree, hasControl } from "../_shared/wire-values.ts";
import {
  BedrockProtocolError,
  MAX_EVENTS,
  MAX_FRAME_BYTES,
  MAX_HEADER_BYTES,
  MAX_PAYLOAD_BYTES,
  asString,
  parseJsonObject,
  protocolError,
  requiredText,
} from "./converse-protocol.ts";
import type { BedrockConverseResult, StreamState } from "./converse.ts";
import { applyEvent, failOnCredential } from "./converse-result.ts";

function readInt64(view: DataView, offset: number, unsigned: boolean): ControlValue {
  const value = unsigned ? view.getBigUint64(offset, false) : view.getBigInt64(offset, false);
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : value.toString();
}

function parseHeaders(input: Uint8Array): { readonly values: ControlObject; readonly raw: string } {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const values: Record<string, ControlValue> = Object.create(null) as Record<string, ControlValue>;
  const names = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let offset = 0;
  try {
    while (offset < input.byteLength) {
      const nameLength = input[offset++];
      if (nameLength === undefined || nameLength === 0 || offset + nameLength + 1 > input.length) {
        protocolError("malformed-eventstream-header");
      }
      const name = decoder.decode(input.subarray(offset, offset + nameLength));
      if (hasControl(name)) protocolError("malformed-eventstream-header");
      offset += nameLength;
      if (names.has(name)) protocolError("duplicate-eventstream-header");
      names.add(name);
      const type = input[offset++];
      if (type === undefined) protocolError("malformed-eventstream-header");
      let value: ControlValue;
      switch (type) {
        case 0:
          value = true;
          break;
        case 1:
          value = false;
          break;
        case 2:
          if (offset + 1 > input.length) protocolError("malformed-eventstream-header");
          value = view.getInt8(offset++);
          break;
        case 3:
          if (offset + 2 > input.length) protocolError("malformed-eventstream-header");
          value = view.getInt16(offset, false);
          offset += 2;
          break;
        case 4:
          if (offset + 4 > input.length) protocolError("malformed-eventstream-header");
          value = view.getInt32(offset, false);
          offset += 4;
          break;
        case 5:
        case 8:
          if (offset + 8 > input.length) protocolError("malformed-eventstream-header");
          value = readInt64(view, offset, type === 8);
          offset += 8;
          break;
        case 6:
        case 7: {
          if (offset + 2 > input.length) protocolError("malformed-eventstream-header");
          const length = view.getUint16(offset, false);
          offset += 2;
          if (length === 0 || offset + length > input.length) {
            protocolError("malformed-eventstream-header");
          }
          const headerValueBytes = input.subarray(offset, offset + length);
          offset += length;
          value =
            type === 7
              ? decoder.decode(headerValueBytes)
              : {
                  eventStreamType: "byte_array",
                  base64: Buffer.from(headerValueBytes).toString("base64"),
                };
          break;
        }
        case 9: {
          if (offset + 16 > input.length) protocolError("malformed-eventstream-header");
          value = {
            eventStreamType: "uuid",
            hex: Buffer.from(input.subarray(offset, offset + 16)).toString("hex"),
          };
          offset += 16;
          break;
        }
        default:
          protocolError("unsupported-eventstream-header-type");
      }
      values[name] = value;
    }
  } catch (error) {
    if (error instanceof BedrockProtocolError) throw error;
    protocolError("malformed-eventstream-header");
  }
  return { values, raw: Buffer.from(input).toString("base64") };
}

export function decodeFrame(
  state: StreamState,
  frame: Uint8Array,
): BedrockConverseResult | undefined {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const totalLength = view.getUint32(0, false);
  const headerLength = view.getUint32(4, false);
  const preludeCrc = view.getUint32(8, false);
  if (crc32(frame.subarray(0, 8)) >>> 0 !== preludeCrc) protocolError("invalid-prelude-crc");
  if (
    totalLength !== frame.byteLength ||
    totalLength < 16 ||
    totalLength > MAX_FRAME_BYTES ||
    headerLength > MAX_HEADER_BYTES ||
    headerLength > totalLength - 16
  ) {
    protocolError("invalid-eventstream-length");
  }
  const messageCrc = view.getUint32(totalLength - 4, false);
  if (crc32(frame.subarray(0, totalLength - 4)) >>> 0 !== messageCrc) {
    protocolError("invalid-message-crc");
  }
  const headerStart = 12;
  const payloadStart = headerStart + headerLength;
  const payloadBytes = frame.subarray(payloadStart, totalLength - 4);
  if (payloadBytes.byteLength > MAX_PAYLOAD_BYTES) protocolError("payload-limit-exceeded");
  const parsedHeaders = parseHeaders(frame.subarray(headerStart, payloadStart));
  const messageType = asString(parsedHeaders.values[":message-type"]);
  const eventType = asString(parsedHeaders.values[":event-type"]);
  const contentType = asString(parsedHeaders.values[":content-type"]);
  if (messageType !== "event" && messageType !== "error" && messageType !== "exception") {
    protocolError("invalid-eventstream-message-type");
  }
  if (messageType === "event" && (!eventType || contentType !== "application/json")) {
    protocolError("invalid-eventstream-event-headers");
  }
  const rawType = eventType ?? asString(parsedHeaders.values[":exception-type"]);
  if (!rawType) protocolError("missing-eventstream-event-type");
  const type = requiredText(rawType, "invalid-eventstream-event-type");

  let data: string;
  let payload: ControlObject;
  try {
    data = new TextDecoder("utf-8", { fatal: true }).decode(payloadBytes);
    payload = parseJsonObject(data, "malformed-event-payload");
  } catch (error) {
    if (error instanceof BedrockProtocolError) throw error;
    protocolError("invalid-event-payload-utf8");
  }
  const headers = parsedHeaders.values;
  if (
    Buffer.from(frame.subarray(headerStart, payloadStart)).includes(
      Buffer.from(state.selection.apiKey),
    )
  ) {
    state.secretObserved = true;
    protocolError("credential-reflected-in-response");
  }
  failOnCredential(state, headers);
  if (reflectsSelectedCredential(data, state.selection.apiKey)) {
    state.secretObserved = true;
    protocolError("credential-reflected-in-response");
  }
  failOnCredential(state, payload);
  if (state.events.length >= MAX_EVENTS) protocolError("event-count-limit-exceeded");
  const event = freezeTree({
    type,
    messageType,
    headers,
    headerBytes: parsedHeaders.raw,
    data,
    payload,
  });
  state.events.push(event);
  return applyEvent(state, event);
}

export function frameLength(prefix: Uint8Array): number {
  const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  const totalLength = view.getUint32(0, false);
  const headerLength = view.getUint32(4, false);
  if (crc32(prefix.subarray(0, 8)) >>> 0 !== view.getUint32(8, false)) {
    protocolError("invalid-prelude-crc");
  }
  if (
    totalLength < 16 ||
    totalLength > MAX_FRAME_BYTES ||
    headerLength > MAX_HEADER_BYTES ||
    headerLength > totalLength - 16
  ) {
    protocolError("invalid-eventstream-length");
  }
  return totalLength;
}
