/**
 * jardopi-debug/rpc — Debug Adapter Protocol base-protocol framing.
 *
 * DAP speaks JSON over the same `Content-Length: N\r\n\r\n<json>` framing as LSP,
 * but the message shape is DAP's own: a monotonic `seq`, a `type`
 * (request|response|event), and command/event fields rather than JSON-RPC's
 * method/id. This module is the pure codec — encode a message to a framed
 * buffer, incrementally decode framed messages from a byte stream — so it
 * unit-tests without spawning an adapter. (Duplicated rather than shared with
 * code-intel: L1 forbids importing another extension.)
 */

/** A DAP protocol message: request, response, or event (fields per `type`). */
export interface DapMessage {
  seq?: number;
  type?: "request" | "response" | "event";
  /** request */
  command?: string;
  arguments?: unknown;
  /** response */
  request_seq?: number;
  success?: boolean;
  message?: string;
  body?: unknown;
  /** event */
  event?: string;
}

/** Frame a message as `Content-Length: N\r\n\r\n<json>` (length in bytes). */
export function encodeMessage(message: DapMessage): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

const HEADER_SEPARATOR = Buffer.from("\r\n\r\n", "ascii");

/** Accumulates stream chunks and yields complete decoded messages. */
export class MessageBuffer {
  private buffer: Buffer = Buffer.alloc(0);

  /** Append a chunk and return every message now fully available. */
  append(chunk: Buffer): DapMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: DapMessage[] = [];
    for (;;) {
      const message = this.next();
      if (message === undefined) break;
      messages.push(message);
    }
    return messages;
  }

  private next(): DapMessage | undefined {
    const headerEnd = this.buffer.indexOf(HEADER_SEPARATOR);
    if (headerEnd === -1) return undefined;
    const header = this.buffer.subarray(0, headerEnd).toString("ascii");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (match?.[1] === undefined) {
      // Malformed header — drop it so the stream can recover.
      this.buffer = this.buffer.subarray(headerEnd + HEADER_SEPARATOR.length);
      return undefined;
    }
    const length = Number(match[1]);
    const bodyStart = headerEnd + HEADER_SEPARATOR.length;
    if (this.buffer.length < bodyStart + length) return undefined;
    const body = this.buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
    this.buffer = this.buffer.subarray(bodyStart + length);
    try {
      return JSON.parse(body) as DapMessage;
    } catch {
      return undefined;
    }
  }
}
