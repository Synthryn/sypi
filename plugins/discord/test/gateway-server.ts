import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";

/** A stand-in for Discord's Gateway: a WebSocket server on loopback that speaks text frames only. */
export interface FakeGateway {
  /** The `ws://` address of the Gateway. */
  readonly url: string;
  /** What the client sent, parsed. */
  readonly received: unknown[];
  /** The number of client connections accepted so far. */
  connections(): number;
  /** Sends one Gateway frame to the connected client. */
  push(payload: unknown): void;
  /** Ends the connection from the server side, as the Gateway does when it drops a client. */
  hangUp(code?: number): void;
  /** While true the server does not acknowledge heartbeats (a link that went quiet). */
  mute: boolean;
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

/** Writes `data` unless the server already ended or dropped the link: a client frame can still arrive after the close frame went out. */
function send(socket: Duplex, data: Buffer): void {
  if (socket.writable) socket.write(data);
}

export async function fakeGateway(interval = 60): Promise<FakeGateway> {
  const received: unknown[] = [];
  const sockets = new Set<Duplex>();
  let accepted = 0;
  const server: Server = createServer();
  server.on("upgrade", (request, socket) => {
    accepted++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    // A client that hung up first fails the write still on its way to it.
    socket.on("error", () => undefined);
    const key = String(request.headers["sec-websocket-key"]);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${createHash("sha1")
          .update(key + GUID)
          .digest("base64")}\r\n\r\n`,
    );
    socket.on("data", (chunk) => {
      for (const text of frames(chunk)) {
        const sent = JSON.parse(text) as { op?: number };
        received.push(sent);
        if (sent.op === 1 && !api.mute) send(socket, frame(JSON.stringify({ op: 11 })));
      }
    });
    // The Gateway's first frame on a new link: how often to beat.
    socket.write(frame(JSON.stringify({ op: 10, d: { heartbeat_interval: interval } })));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const api: FakeGateway = {
    mute: false,
    url: `ws://127.0.0.1:${address.port}`,
    received,
    connections: () => accepted,
    push: (payload) => {
      for (const socket of sockets) send(socket, frame(JSON.stringify(payload)));
    },
    hangUp: (code) => {
      // A close frame carries the code the Gateway ends with; without one the connection just drops.
      const end = code === undefined ? undefined : Buffer.from([0x88, 2, code >> 8, code & 255]);
      for (const socket of sockets) {
        if (end === undefined) socket.destroy();
        else if (socket.writable) socket.end(end);
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
  return api;
}
