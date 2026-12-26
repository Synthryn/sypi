import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { join } from "node:path";

/**
 * The relay to the person's own Chrome. A small extension (plugins/browser/extension) connects here
 * over a WebSocket on 127.0.0.1 and carries DevTools commands for tabs the person approved.
 * WebSocket rather than Native Messaging: an MV3 service worker can open it with no host binary or
 * OS-level manifest to install, and it is checked here per connection (see docs/browser-relay.md).
 */
export const PROTOCOL = "sypi-relay.v2";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 16 * 1024 * 1024;
const PAIRING_FILE = "relay-pairing.json";
/** What a connection may send, and how long it has, before it has proved the pairing. */
const MAX_UNPROVEN = 4096;
const PROOF_MS = 10_000;
const HEX32 = /^[0-9a-f]{64}$/u;

type Json = Record<string, unknown>;

export const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");
/** HMAC over both nonces, keyed by the token's hash; `role` keeps one side's proof from being the other's. */
const prove = (hash: string, role: "relay" | "extension", a: string, b: string): Buffer =>
  createHmac("sha256", Buffer.from(hash, "hex")).update(`${PROTOCOL}|${role}|${a}|${b}`).digest();
/** Makes a new token, keeps its hash in `dir` (replacing an older pairing) and returns the token. */
export function pair(dir: string): string {
  const token = randomBytes(32).toString("hex");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, PAIRING_FILE), JSON.stringify({ hash: hashToken(token) }), {
    mode: 0o600,
  });
  return token;
}
const pairingJson = (dir: string): Json => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, PAIRING_FILE), "utf8"));
    return typeof parsed === "object" && parsed !== null ? (parsed as Json) : {};
  } catch {
    return {};
  }
};
/** Where the paired extension's id is kept: the pairing file, or memory when there is no state folder. */
export interface ExtensionPin {
  get(): string | undefined;
  set(id: string): void;
}
export const memoryPin = (): ExtensionPin => {
  let id: string | undefined;
  return { get: () => id, set: (next) => void (id = next) };
};
/** The extension id is pinned on the first connection after pairing; `pair` clears it. */
export const filePin = (dir: string): ExtensionPin => ({
  get() {
    const id = pairingJson(dir)["extension"];
    return typeof id === "string" ? id : undefined;
  },
  set(id) {
    writeFileSync(join(dir, PAIRING_FILE), JSON.stringify({ ...pairingJson(dir), extension: id }), {
      mode: 0o600,
    });
  },
});
export function pairedHash(dir: string): string | undefined {
  const hash = pairingJson(dir)["hash"];
  return typeof hash === "string" && /^[0-9a-f]{64}$/u.test(hash) ? hash : undefined;
}

/** WebSocket framing as RFC 6455 defines it. */
export interface Frame {
  opcode: number;
  payload: Buffer;
}
export function encodeFrame(payload: Buffer | string, opcode = 1, mask = false): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload) : payload;
  const head =
    body.length < 126
      ? Buffer.from([0x80 | opcode, body.length])
      : body.length < 65536
        ? Buffer.from([0x80 | opcode, 126, body.length >> 8, body.length & 255])
        : Buffer.concat([Buffer.from([0x80 | opcode, 127]), Buffer.alloc(8)]);
  if (body.length >= 65536) head.writeBigUInt64BE(BigInt(body.length), 2);
  if (!mask) return Buffer.concat([head, body]);
  const key = randomBytes(4);
  head[1] = (head[1] as number) | 0x80;
  return Buffer.concat([head, key, body.map((byte, at) => byte ^ (key[at % 4] as number))]);
}
/** Splits a byte stream into whole messages; throws on anything a peer must not send. */
export class FrameReader {
  private pending = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private partOpcode = 0;
  private partSize = 0;
  constructor(
    /** A server requires every client frame masked. */
    private readonly requireMask: boolean,
    public max = MAX_MESSAGE,
  ) {}
  push(chunk: Buffer): Frame[] {
    this.pending = Buffer.concat([this.pending, chunk]);
    const out: Frame[] = [];
    for (;;) {
      const buf = this.pending;
      if (buf.length < 2) return out;
      const b0 = buf[0] as number;
      const b1 = buf[1] as number;
      if (b0 & 0x70) throw new Error("Reserved bits set");
      const opcode = b0 & 15;
      const fin = (b0 & 0x80) !== 0;
      const masked = (b1 & 0x80) !== 0;
      if (this.requireMask && !masked) throw new Error("Unmasked client frame");
      let length = b1 & 127;
      let at = 2;
      if (length === 126) {
        if (buf.length < 4) return out;
        length = buf.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buf.length < 10) return out;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(this.max)) throw new Error("Frame too large");
        length = Number(big);
        at = 10;
      }
      if (length > this.max || this.partSize + length > this.max)
        throw new Error("Frame too large");
      if (opcode >= 8 && (!fin || length > 125)) throw new Error("Bad control frame");
      const need = at + (masked ? 4 : 0) + length;
      if (buf.length < need) return out;
      const key = masked ? buf.subarray(at, at + 4) : undefined;
      const start = at + (masked ? 4 : 0);
      const raw = buf.subarray(start, need);
      const payload = Buffer.from(key ? raw.map((byte, i) => byte ^ (key[i % 4] as number)) : raw);
      this.pending = buf.subarray(need);
      if (opcode >= 8) {
        out.push({ opcode, payload });
        continue;
      }
      if (opcode === 0) {
        if (this.partOpcode === 0) throw new Error("Unexpected continuation");
      } else {
        if (this.partOpcode !== 0) throw new Error("Interleaved data frames");
        this.partOpcode = opcode;
      }
      this.parts.push(payload);
      this.partSize += length;
      if (fin) {
        out.push({ opcode: this.partOpcode, payload: Buffer.concat(this.parts) });
        this.parts = [];
        this.partOpcode = 0;
        this.partSize = 0;
      }
    }
  }
}

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
/** Only a Host that names this machine and this port: a rebinding page reaches us under its own name. */
function loopbackHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const at = host.lastIndexOf(":");
  const name = at > host.lastIndexOf("]") ? host.slice(0, at) : host;
  const given = at > host.lastIndexOf("]") ? host.slice(at + 1) : "";
  return LOOPBACK.includes(name) && given === String(port);
}
/** A web page always sends its own Origin; only an extension may connect. Returns its id. */
const extensionId = (origin: string | undefined): string | undefined =>
  /^chrome-extension:\/\/([a-p]{32})$/u.exec(origin ?? "")?.[1];

type Listener = (event: Json) => void;

export class Relay {
  private server: Server | undefined;
  private client: Duplex | undefined;
  /** Every upgraded socket, proved or not, so closing the relay ends them all. */
  private readonly sockets = new Set<Duplex>();
  private port = 0;
  private serial = 0;
  private readonly pending = new Map<
    number,
    { resolve(value: Json): void; reject(error: Error): void; timer: NodeJS.Timeout }
  >();
  private readonly listeners = new Set<Listener>();
  constructor(
    /** SHA-256 of the pairing token; absent means unpaired, which refuses everyone. */
    private readonly paired: () => string | undefined,
    /** The one extension id that may connect: pinned by the first valid connection after pairing. */
    private readonly pin: ExtensionPin,
  ) {}
  get listening(): boolean {
    return this.server?.listening === true;
  }
  get connected(): boolean {
    return this.client !== undefined;
  }
  get boundPort(): number {
    return this.port;
  }
  async listen(port: number): Promise<number> {
    if (this.server?.listening) return this.port;
    const server = createServer((req, res) => {
      // There is no plain HTTP surface: only the WebSocket upgrade is served.
      const known = loopbackHost(req.headers.host, this.port);
      res.writeHead(known ? 404 : 403, { Connection: "close" }).end();
    });
    server.on("upgrade", (req, socket) => this.upgrade(req, socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    this.server = server;
    const address = server.address();
    this.port = typeof address === "object" && address ? address.port : 0;
    return this.port;
  }
  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  request(op: string, params: Json = {}, timeoutMs = 15000): Promise<Json> {
    const client = this.client;
    if (!client) return Promise.reject(new Error("The Chrome extension is not connected"));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The Chrome extension did not answer ${op}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      client.write(encodeFrame(JSON.stringify({ id, op, ...params })));
    });
  }
  /** Drops the connected extension (a new pairing, or the plugin stopping). */
  drop(): void {
    this.client?.end(encodeFrame(Buffer.alloc(2, 0), 8));
    this.client?.destroy();
  }
  async close(): Promise<void> {
    this.drop();
    for (const socket of this.sockets) socket.destroy();
    const server = this.server;
    this.server = undefined;
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private refuse(socket: Duplex, status: string): void {
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  private upgrade(req: IncomingMessage, socket: Duplex): void {
    socket.on("error", () => undefined);
    if (!loopbackHost(req.headers.host, this.port)) return this.refuse(socket, "403 Forbidden");
    const id = extensionId(req.headers.origin);
    if (!id) return this.refuse(socket, "403 Forbidden");
    const key = req.headers["sec-websocket-key"];
    if (
      req.headers.upgrade?.toLowerCase() !== "websocket" ||
      req.headers["sec-websocket-version"] !== "13" ||
      typeof key !== "string"
    )
      return this.refuse(socket, "400 Bad Request");
    const hash = this.paired();
    const offered = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((item) => item.trim());
    if (!hash || !offered.includes(PROTOCOL)) return this.refuse(socket, "401 Unauthorized");
    const pinned = this.pin.get();
    if (pinned !== undefined && pinned !== id) return this.refuse(socket, "403 Forbidden");
    const accept = createHash("sha1")
      .update(key + GUID)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${PROTOCOL}\r\n\r\n`,
    );
    this.serve(socket, id);
  }
  /**
   * A new socket is nobody until it answers the challenge: it gets no operations, anything else it
   * sends ends it, and it neither replaces the connected extension nor pins its id.
   */
  private serve(socket: Duplex, id: string): void {
    const reader = new FrameReader(true, MAX_UNPROVEN);
    const late = setTimeout(() => socket.destroy(), PROOF_MS);
    let nonces: { a: string; b: string } | undefined;
    const handshake = (text: string): void => {
      const { a, proof } = Object(JSON.parse(text)) as Json;
      const hash = this.paired();
      if (!hash) throw new Error("Unpaired");
      if (!nonces) {
        if (typeof a !== "string" || !HEX32.test(a)) throw new Error("Bad hello");
        nonces = { a, b: randomBytes(32).toString("hex") };
        const signed = prove(hash, "relay", a, nonces.b).toString("hex");
        socket.write(encodeFrame(JSON.stringify({ b: nonces.b, proof: signed })));
        return;
      }
      const expected = prove(hash, "extension", nonces.a, nonces.b);
      if (
        typeof proof !== "string" ||
        !HEX32.test(proof) ||
        !timingSafeEqual(Buffer.from(proof, "hex"), expected)
      )
        throw new Error("Bad proof");
      const pinned = this.pin.get();
      if (pinned !== undefined && pinned !== id) throw new Error("Another extension is paired");
      if (pinned === undefined) this.pin.set(id);
      clearTimeout(late);
      this.drop();
      reader.max = MAX_MESSAGE;
      this.client = socket;
      for (const listener of this.listeners) listener({ event: "connected" });
    };
    const gone = () => {
      clearTimeout(late);
      this.sockets.delete(socket);
      if (this.client !== socket) return;
      this.client = undefined;
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("The Chrome extension disconnected"));
      }
      this.pending.clear();
      for (const listener of this.listeners) listener({ event: "disconnected" });
    };
    this.sockets.add(socket);
    socket.on("data", (chunk: Buffer) => {
      try {
        for (const frame of reader.push(chunk)) {
          if (frame.opcode === 8) socket.end(encodeFrame(frame.payload.subarray(0, 2), 8));
          else if (frame.opcode === 9) socket.write(encodeFrame(frame.payload, 10));
          else if (frame.opcode === 1) {
            const text = frame.payload.toString("utf8");
            if (this.client === socket) this.message(text);
            else handshake(text);
          } else if (frame.opcode !== 10) throw new Error("Unsupported frame");
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on("close", gone);
  }
  private message(text: string): void {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    const message = parsed as Json;
    if (typeof message["event"] === "string") {
      for (const listener of this.listeners) listener(message);
      return;
    }
    const id = message["id"];
    const waiter = typeof id === "number" ? this.pending.get(id) : undefined;
    if (!waiter || typeof id !== "number") return;
    clearTimeout(waiter.timer);
    this.pending.delete(id);
    if (typeof message["error"] === "string") waiter.reject(new Error(message["error"]));
    else {
      const result = message["result"];
      waiter.resolve(typeof result === "object" && result !== null ? (result as Json) : {});
    }
  }
}
