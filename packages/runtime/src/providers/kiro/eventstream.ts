import { crc32 } from "node:zlib";

/** One decoded AWS event-stream frame: string-valued headers plus the raw payload. */
export interface EventFrame {
  readonly headers: Readonly<Record<string, string>>;
  readonly payload: Uint8Array;
}

const MAX_FRAME_BYTES = 24 * 1024 * 1024;
const MAX_HEADER_BYTES = 128 * 1024;
const DECODER = new TextDecoder();

export class EventStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EventStreamError";
  }
}

function parseHeaders(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Record<string, string> = {};
  let at = 0;
  const need = (n: number): void => {
    if (at + n > bytes.length) throw new EventStreamError("header overruns block");
  };
  while (at < bytes.length) {
    const nameLength = view.getUint8(at++);
    need(nameLength + 1);
    const name = DECODER.decode(bytes.subarray(at, at + nameLength));
    at += nameLength;
    const type = view.getUint8(at++);
    switch (type) {
      case 0:
        out[name] = "true";
        break;
      case 1:
        out[name] = "false";
        break;
      case 2:
        need(1);
        out[name] = String(view.getInt8(at));
        at += 1;
        break;
      case 3:
        need(2);
        out[name] = String(view.getInt16(at));
        at += 2;
        break;
      case 4:
        need(4);
        out[name] = String(view.getInt32(at));
        at += 4;
        break;
      case 5:
      case 8:
        need(8);
        out[name] = view.getBigInt64(at).toString();
        at += 8;
        break;
      case 6:
      case 7: {
        need(2);
        const length = view.getUint16(at);
        at += 2;
        need(length);
        const value = bytes.subarray(at, at + length);
        out[name] = type === 7 ? DECODER.decode(value) : Buffer.from(value).toString("base64");
        at += length;
        break;
      }
      case 9:
        need(16);
        out[name] = Buffer.from(bytes.subarray(at, at + 16)).toString("hex");
        at += 16;
        break;
      default:
        throw new EventStreamError(`unsupported header type ${type}`);
    }
  }
  return out;
}

/** Incremental decoder: feed arbitrary chunks, receive every frame completed so far. */
export class EventStreamDecoder {
  #buffer = new Uint8Array(0);

  /** Bytes held back waiting for the rest of a frame. */
  get leftover(): number {
    return this.#buffer.length;
  }

  push(chunk: Uint8Array): EventFrame[] {
    if (chunk.length > 0) {
      const joined = new Uint8Array(this.#buffer.length + chunk.length);
      joined.set(this.#buffer);
      joined.set(chunk, this.#buffer.length);
      this.#buffer = joined;
    }
    const frames: EventFrame[] = [];
    for (;;) {
      if (this.#buffer.length < 12) break;
      const view = new DataView(this.#buffer.buffer, this.#buffer.byteOffset, this.#buffer.length);
      const total = view.getUint32(0);
      const headerLength = view.getUint32(4);
      if (crc32(this.#buffer.subarray(0, 8)) !== view.getUint32(8)) {
        throw new EventStreamError("prelude CRC mismatch");
      }
      if (
        total < 16 ||
        total > MAX_FRAME_BYTES ||
        headerLength > MAX_HEADER_BYTES ||
        headerLength > total - 16
      ) {
        throw new EventStreamError("invalid frame length");
      }
      if (this.#buffer.length < total) break;
      const frame = this.#buffer.subarray(0, total);
      if (crc32(frame.subarray(0, total - 4)) !== view.getUint32(total - 4)) {
        throw new EventStreamError("message CRC mismatch");
      }
      frames.push({
        headers: parseHeaders(frame.subarray(12, 12 + headerLength)),
        payload: frame.slice(12 + headerLength, total - 4),
      });
      this.#buffer = this.#buffer.slice(total);
    }
    return frames;
  }
}
