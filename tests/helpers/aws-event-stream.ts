import { crc32 } from "node:zlib";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";

function stringHeader(name: string, value: string): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = nameBytes.length;
  bytes.set(nameBytes, 1);
  bytes[1 + nameBytes.length] = 7;
  view.setUint16(2 + nameBytes.length, valueBytes.length, false);
  bytes.set(valueBytes, 4 + nameBytes.length);
  return bytes;
}

// Synthetic AWS EventStream frames; callers retain control of malformed payloads and CRC damage.
export function eventFrame(
  type: string,
  value: ControlObject,
  options: { readonly messageType?: "event" | "error" | "exception"; readonly data?: string } = {},
): Uint8Array {
  const messageType = options.messageType ?? "event";
  const headers = [stringHeader(":message-type", messageType)];
  if (messageType === "event") headers.push(stringHeader(":event-type", type));
  else headers.push(stringHeader(":exception-type", type));
  headers.push(stringHeader(":content-type", "application/json"));
  const headerLength = headers.reduce((total, entry) => total + entry.length, 0);
  const headerBytes = new Uint8Array(headerLength);
  let headerOffset = 0;
  for (const entry of headers) {
    headerBytes.set(entry, headerOffset);
    headerOffset += entry.length;
  }
  const payload = new TextEncoder().encode(options.data ?? JSON.stringify(value));
  const frame = new Uint8Array(16 + headerLength + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerLength, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerLength);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}
