/**
 * jardopi-code-intel/rpc — LSP base-protocol framing.
 *
 * Language servers speak JSON-RPC 2.0 framed with `Content-Length` headers over
 * stdio. This module is the pure codec: encode a message to a framed buffer,
 * and incrementally decode framed messages out of a byte stream. No transport,
 * no server — just bytes in and objects out, so it unit-tests without spawning
 * anything.
 */

export interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: number | string | undefined;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** Frame a message as `Content-Length: N\r\n\r\n<json>` (length in bytes). */
export function encodeMessage(message: JsonRpcMessage): Buffer {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

const HEADER_SEPARATOR = Buffer.from("\r\n\r\n", "ascii");

/** Accumulates stream chunks and yields complete decoded messages. */
export class MessageBuffer {
  private buffer: Buffer = Buffer.alloc(0);

  /** Append a chunk and return every message now fully available. */
  append(chunk: Buffer): JsonRpcMessage[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: JsonRpcMessage[] = [];
    for (;;) {
      const message = this.next();
      if (message === undefined) break;
      messages.push(message);
    }
    return messages;
  }

  private next(): JsonRpcMessage | undefined {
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
      return JSON.parse(body) as JsonRpcMessage;
    } catch {
      return undefined;
    }
  }
}
