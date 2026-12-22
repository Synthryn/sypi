import { isRecord } from "../../../../protocol/src/value-guards.ts";
import { gunzipSync } from "node:zlib";
import { errorResponse } from "./chat-sse.ts";

/** Connect streaming envelope: 1 flag byte, 4-byte big-endian length, payload. */
export const FLAG_COMPRESSED = 0x01;
export const FLAG_END_STREAM = 0x02;
const HEADER_BYTES = 5;

export function frameConnect(payload: Uint8Array, flags = 0): Uint8Array {
  const frame = new Uint8Array(HEADER_BYTES + payload.length);
  frame[0] = flags;
  new DataView(frame.buffer).setUint32(1, payload.length);
  frame.set(payload, HEADER_BYTES);
  return frame;
}

interface ConnectFrame {
  readonly flags: number;
  readonly payload: Uint8Array;
}

export class ConnectError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`Connect error ${code}: ${message}`);
    this.code = code;
  }
}

/**
 * Incremental decoder. A length prefix above `maxPayload` throws before any of that payload is
 * buffered, so a corrupt prefix cannot make the reader hold gigabytes. Gzip frames are inflated.
 */
export class ConnectDecoder {
  private pending: Uint8Array = new Uint8Array(0);
  private readonly maxPayload: number;

  constructor(maxPayload = 16 * 1024 * 1024) {
    this.maxPayload = maxPayload;
  }

  *decode(chunk: Uint8Array): Generator<ConnectFrame> {
    const joined = new Uint8Array(this.pending.length + chunk.length);
    joined.set(this.pending, 0);
    joined.set(chunk, this.pending.length);
    this.pending = joined;
    for (;;) {
      if (this.pending.length < HEADER_BYTES) return;
      const view = new DataView(this.pending.buffer, this.pending.byteOffset, this.pending.length);
      const length = view.getUint32(1);
      if (length > this.maxPayload) throw new ConnectError("resource_exhausted", "frame too large");
      if (this.pending.length < HEADER_BYTES + length) return;
      const flags = this.pending[0] ?? 0;
      const raw = this.pending.slice(HEADER_BYTES, HEADER_BYTES + length);
      this.pending = this.pending.subarray(HEADER_BYTES + length);
      yield { flags, payload: flags & FLAG_COMPRESSED ? new Uint8Array(gunzipSync(raw)) : raw };
    }
  }

  /** Bytes of a frame that never completed; non-zero at end of stream means a truncated reply. */
  get leftover(): number {
    return this.pending.length;
  }
}

/** The error in an end-of-stream trailer or an error body, or undefined when it holds none. */
export function connectErrorOf(text: string): ConnectError | undefined {
  if (text.trim() === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    const root = isRecord(parsed) ? parsed : undefined;
    const error: unknown = root?.["error"] ?? root;
    const code = isRecord(error) && typeof error["code"] === "string" ? error["code"] : "";
    const message = isRecord(error) && typeof error["message"] === "string" ? error["message"] : "";
    return code === "" && message === "" ? undefined : new ConnectError(code || "unknown", message);
  } catch {
    return undefined;
  }
}

/** The model host answered the run request with a refusing status. */
export class HostRejected extends Error {
  readonly status: number;
  constructor(host: string, status: number) {
    super(`${host} rejected the request (status ${status})`);
    this.status = status;
  }
}

/** The HTTP refusal a transport failure stands for, or undefined when it is not one. */
export function refusalOf(error: unknown): Response | undefined {
  if (error instanceof ConnectError)
    return errorResponse(statusOfConnect(error.code), error.message);
  if (error instanceof HostRejected) return errorResponse(error.status, error.message);
  return undefined;
}

/** HTTP status a Connect code stands for, so the runtime's status-based classes apply. */
export function statusOfConnect(code: string): number {
  switch (code) {
    case "unauthenticated":
      return 401;
    case "permission_denied":
      return 403;
    case "resource_exhausted":
      return 429;
    case "invalid_argument":
    case "failed_precondition":
    case "out_of_range":
      return 400;
    case "not_found":
      return 404;
    case "unavailable":
      return 503;
    case "deadline_exceeded":
      return 504;
    default:
      return 500;
  }
}
