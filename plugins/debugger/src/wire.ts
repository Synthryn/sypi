/** Debug Adapter Protocol framing: `Content-Length: n` header, blank line, n bytes of JSON. */
const MAX_FRAME = 16 * 1024 * 1024;

export function encode(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
}

export class Decoder {
  private buffer = Buffer.alloc(0);

  /** Adds bytes and returns every message that is now complete. */
  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    for (;;) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) break;
      const match = /^content-length:\s*(\d+)/imu.exec(
        this.buffer.subarray(0, end).toString("ascii"),
      );
      if (!match) throw new Error("DAP frame without Content-Length");
      const length = Number(match[1]);
      if (length > MAX_FRAME) throw new Error("DAP frame too large");
      if (this.buffer.length < end + 4 + length) break;
      const body = this.buffer.subarray(end + 4, end + 4 + length);
      this.buffer = this.buffer.subarray(end + 4 + length);
      messages.push(JSON.parse(body.toString("utf8")));
    }
    return messages;
  }
}
