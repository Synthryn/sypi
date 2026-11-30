import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";

/** A stand-in for Slack's Socket Mode endpoint: a WebSocket server on loopback that speaks text frames only. */
export interface FakeSocketMode {
  /** The `ws://` address `apps.connections.open` hands out. */
  readonly url: string;
  /** What the client sent, parsed. */
  readonly received: unknown[];
  /** The number of client connections accepted so far. */
  connections(): number;
  /** Sends one Socket Mode envelope to the connected client. */
  push(envelope: unknown): void;
  /** Ends the connection from the server side, as Slack does when it asks a client to reconnect. */
  hangUp(): void;
  close(): Promise<void>;
}

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** One unmasked text frame, as a server sends it. */
function frame(text: string): Buffer {
  const body = Buffer.from(text);
  const head =
    body.length < 126
      ? Buffer.from([0x81, body.length])
      : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
  return Buffer.concat([head, body]);
}

/** The text of every complete masked client frame in `chunk` (close and ping frames are skipped). */
function frames(chunk: Buffer): string[] {
  const out: string[] = [];
  let at = 0;
  while (at + 2 <= chunk.length) {
    const opcode = chunk.readUInt8(at) & 15;
    let length = chunk.readUInt8(at + 1) & 127;
    let start = at + 2;
    if (length === 126) {
      length = chunk.readUInt16BE(start);
      start += 2;
    }
    const mask = chunk.subarray(start, start + 4);
    const payload = Buffer.from(chunk.subarray(start + 4, start + 4 + length));
    payload.forEach((byte, index) => (payload[index] = byte ^ (mask[index % 4] ?? 0)));
    if (opcode === 1) out.push(payload.toString("utf8"));
    at = start + 4 + length;
  }
  return out;
}

export async function fakeSocketMode(): Promise<FakeSocketMode> {
  const received: unknown[] = [];
  const sockets = new Set<Duplex>();
  let accepted = 0;
  const server: Server = createServer();
  server.on("upgrade", (request, socket) => {
    accepted++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const key = String(request.headers["sec-websocket-key"]);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${createHash("sha1")
          .update(key + GUID)
          .digest("base64")}\r\n\r\n`,
    );
    socket.on("data", (chunk) => {
      for (const text of frames(chunk)) received.push(JSON.parse(text));
    });
    // Slack's first frame on a new link.
    socket.write(frame(JSON.stringify({ type: "hello" })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    url: `ws://127.0.0.1:${address.port}/link/?ticket=fixture-ticket`,
    received,
    connections: () => accepted,
    push: (envelope) => {
      for (const socket of sockets) socket.write(frame(JSON.stringify(envelope)));
    },
    hangUp: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
