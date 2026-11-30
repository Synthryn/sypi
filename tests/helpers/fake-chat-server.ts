import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A stand-in for a chat service: a loopback WebSocket server that speaks JSON text frames. */
export interface FakeChatServer {
  readonly url: string;
  /** Every JSON frame the host sent, in order. */
  readonly received: Record<string, unknown>[];
  push(frame: unknown): void;
  /** The first frame (from `from` on) that satisfies `match`, as soon as it arrives. */
  next(
    match: (frame: Record<string, unknown>) => boolean,
    from?: number,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

function encode(text: string): Buffer {
  const body = Buffer.from(text);
  const head =
    body.length < 126
      ? Buffer.from([0x81, body.length])
      : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
}

/** Splits the complete masked client frames off the front of `pending`; returns the rest. */
function decode(pending: Buffer, texts: string[]): Buffer {
  let at = 0;
  for (;;) {
    if (pending.length - at < 2) break;
    const opcode = pending.readUInt8(at) & 15;
    let length = pending.readUInt8(at + 1) & 127;
    let start = at + 2;
    if (length === 126) {
      if (pending.length - at < 4) break;
      length = pending.readUInt16BE(start);
      start += 2;
    }
    if (pending.length < start + 4 + length) break;
    const mask = pending.subarray(start, start + 4);
    const payload = Buffer.from(pending.subarray(start + 4, start + 4 + length));
    payload.forEach((byte, index) => (payload[index] = byte ^ (mask[index % 4] ?? 0)));
    if (opcode === 1) texts.push(payload.toString("utf8"));
    at = start + 4 + length;
  }
  return pending.subarray(at);
}

export async function fakeChatServer(): Promise<FakeChatServer> {
  const received: Record<string, unknown>[] = [];
  const sockets = new Set<Duplex>();
  const waiters = new Set<() => void>();
  const server = createServer();
  server.on("upgrade", (request, socket: Duplex) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${createHash("sha1")
          .update(String(request.headers["sec-websocket-key"]) + GUID)
          .digest("base64")}\r\n\r\n`,
    );
    let pending: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      const texts: string[] = [];
      pending = decode(Buffer.concat([pending, chunk]), texts);
      for (const text of texts) received.push(JSON.parse(text) as Record<string, unknown>);
      for (const wake of waiters) wake();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    url: `ws://127.0.0.1:${address.port}/chat`,
    received,
    push: (frame) => {
      for (const socket of sockets) socket.write(encode(JSON.stringify(frame)));
    },
    next: (match, from = 0, timeoutMs = 10_000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`no matching frame; received ${JSON.stringify(received.slice(from))}`));
        }, timeoutMs);
        function check() {
          const found = received.slice(from).find(match);
          if (!found) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(found);
        }
        waiters.add(check);
        check();
      }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
