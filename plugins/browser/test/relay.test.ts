import { mkdtempSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { handshake } from "../extension/handshake.js";
import { BrowserConsumer, configuration } from "../src/consumer.ts";
import {
  FrameReader,
  PROTOCOL,
  Relay,
  encodeFrame,
  filePin,
  memoryPin,
  hashToken,
  pair,
  pairedHash,
} from "../src/relay.ts";
import { RelayLink } from "../src/relay-link.ts";
import { BrowserSession } from "../src/session.ts";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

async function started() {
  const dir = mkdtempSync(join(tmpdir(), "sypi-relay-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const token = pair(dir);
  const relay = new Relay(() => pairedHash(dir), filePin(dir));
  cleanup.push(() => relay.close());
  const port = await relay.listen(0);
  return { dir, token, relay, port };
}

type Headers = Record<string, string>;
/** What an extension (or an attacker) does: one upgrade request, answered with a status and, on 101, the socket. */
function connect(port: number, protocols: string[], headers: Headers = {}) {
  return new Promise<{ status: number; socket?: Socket }>((resolve) => {
    const req = request({
      host: "127.0.0.1",
      port,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": Buffer.from("0123456789abcdef").toString("base64"),
        ...(protocols.length ? { "Sec-WebSocket-Protocol": protocols.join(", ") } : {}),
        ...headers,
      },
    });
    req.on("upgrade", (res, socket) => {
      cleanup.push(() => void socket.destroy());
      resolve({ status: res.statusCode ?? 0, socket });
    });
    req.on("response", (res) => resolve({ status: res.statusCode ?? 0 }));
    req.on("error", () => resolve({ status: 0 }));
    req.end();
  });
}
const EXT = `chrome-extension://${"a".repeat(32)}`;

/** A connected peer: the messages the relay sent it, and a way to send one. */
function peer(socket: Socket) {
  const reader = new FrameReader(false);
  const seen: Record<string, unknown>[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  socket.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk))
      if (frame.opcode === 1) seen.push(JSON.parse(frame.payload.toString()));
    wake?.();
  });
  socket.on("error", () => undefined);
  socket.on("close", () => {
    closed = true;
    wake?.();
  });
  return {
    seen,
    send: (message: unknown) => socket.write(encodeFrame(JSON.stringify(message), 1, true)),
    /** The next message, or `undefined` once the relay has closed the socket. */
    async next(at = seen.length): Promise<Record<string, unknown> | undefined> {
      while (seen.length <= at) {
        if (closed) break;
        await new Promise<void>((resolve) => (wake = resolve));
      }
      return seen[at];
    },
  };
}

/** The extension itself: upgrades, proves it holds `token`, then answers every request with `{}`. */
async function extension(relay: Relay, port: number, token: string, headers = { Origin: EXT }) {
  const { status, socket } = await connect(port, [PROTOCOL], headers);
  if (!socket) return { status, seen: [] as Record<string, unknown>[] };
  const link = peer(socket);
  const shake = await handshake(token);
  const proved = new Promise<void>((resolve) => {
    const off = relay.onEvent((event) => {
      if (event["event"] !== "connected") return;
      off();
      resolve();
    });
  });
  link.send(shake.hello);
  const proof = await shake.answer(await link.next(0));
  if (!proof) return { status, seen: link.seen, refused: true };
  link.send(proof);
  await proved;
  socket.on("data", () => {
    const asked = link.seen.at(-1);
    if (asked?.["op"]) link.send({ id: asked["id"], result: {} });
  });
  return { status, seen: link.seen };
}

it("pairs once and keeps only the token's hash, private to the user", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-relay-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  expect(pairedHash(dir)).toBeUndefined();
  const token = pair(dir);
  const hash = pairedHash(dir) as string;
  expect(hash).toBe(hashToken(token));
  expect(hash).not.toContain(token);
  expect(statSync(join(dir, "relay-pairing.json")).mode & 0o077).toBe(0);
  // A new pairing replaces the old hash.
  expect(hashToken(pair(dir))).toBe(pairedHash(dir));
  expect(pairedHash(dir)).not.toBe(hash);
});

it("gives a client without the proof no operation and hears nothing from it", async () => {
  const { relay, token, port } = await started();
  const events: unknown[] = [];
  relay.onEvent((event) => events.push(event));
  const attempts = [
    { id: 1, result: {} },
    { event: "cdp", tabId: 1, method: "x" },
    { proof: "0".repeat(64) },
  ];
  for (const message of attempts) {
    const link = peer((await connect(port, [PROTOCOL], { Origin: EXT })).socket as Socket);
    link.send(message);
    await expect(relay.request("tabs")).rejects.toThrow(/not connected/);
    expect(await link.next(0)).toBeUndefined();
  }
  // A guessed proof after a proper hello is refused too.
  const link = peer((await connect(port, [PROTOCOL], { Origin: EXT })).socket as Socket);
  link.send({ a: "1".repeat(64) });
  expect(await link.next(0)).toMatchObject({ b: expect.any(String) });
  link.send({ proof: "0".repeat(64) });
  expect(await link.next(1)).toBeUndefined();
  expect(events).toEqual([]);
  // Control: the paired token is obeyed.
  await extension(relay, port, token);
  expect(await relay.request("tabs")).toEqual({});
});

it("is refused by the extension when it does not hold the pairing, and never sees the token", async () => {
  const { relay, port } = await started();
  const other = "f".repeat(64);
  const { refused } = await extension(relay, port, other);
  expect(refused).toBe(true);
  expect(relay.connected).toBe(false);
});

it("does not let an unproved socket replace the extension or pin an id", async () => {
  const { relay, token, port } = await started();
  const squatter = `chrome-extension://${"b".repeat(32)}`;
  expect((await connect(port, [PROTOCOL], { Origin: squatter })).status).toBe(101);
  const first = await extension(relay, port, token);
  expect((await connect(port, [PROTOCOL], { Origin: EXT })).status).toBe(101);
  expect(await relay.request("tabs")).toEqual({});
  expect(first.seen.at(-1)).toMatchObject({ op: "tabs" });
});

it("refuses an unpaired relay and the old protocol that carried the token", async () => {
  const relay = new Relay(() => undefined, memoryPin());
  cleanup.push(() => relay.close());
  const port = await relay.listen(0);
  expect((await connect(port, [PROTOCOL], { Origin: EXT })).status).toBe(401);
  const paired = await started();
  const old = ["sypi-relay.v1", paired.token];
  expect((await connect(paired.port, old, { Origin: EXT })).status).toBe(401);
});

it("refuses a non-loopback Host or a web page Origin and accepts loopback and an extension", async () => {
  const { port } = await started();
  const proto = [PROTOCOL];
  expect((await connect(port, proto, { Host: `evil.example:${port}` })).status).toBe(403);
  expect((await connect(port, proto, { Host: "127.0.0.1:1" })).status).toBe(403);
  expect((await connect(port, proto, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await connect(port, proto, { Origin: "http://127.0.0.1" })).status).toBe(403);
  expect((await connect(port, proto, { Host: `localhost:${port}`, Origin: EXT })).status).toBe(101);
});

it("pins the first proved extension id after pairing, refuses others, and re-pairing resets", async () => {
  const { dir, relay, token, port } = await started();
  const other = { Origin: `chrome-extension://${"b".repeat(32)}` };
  expect((await connect(port, [PROTOCOL])).status).toBe(403);
  expect((await extension(relay, port, token)).status).toBe(101);
  expect((await extension(relay, port, token, other)).status).toBe(403);
  // Control: the paired id still connects.
  expect((await extension(relay, port, token)).status).toBe(101);
  // A new pairing forgets the id, so the next extension to prove the new token is pinned.
  const next = pair(dir);
  expect((await extension(relay, port, next, other)).status).toBe(101);
  expect((await extension(relay, port, next)).status).toBe(403);
});

it("round-trips requests with a fake extension and a newer connection replaces the older", async () => {
  const { relay, token, port } = await started();
  const first = await extension(relay, port, token);
  expect(await relay.request("tabs")).toEqual({});
  expect(first.seen.at(-1)).toMatchObject({ op: "tabs" });
  const count = first.seen.length;
  await extension(relay, port, token);
  expect(await relay.request("tabs")).toEqual({});
  expect(first.seen.length).toBe(count);
});

it("reads masked, fragmented, split and large frames, and refuses unmasked or oversized input", () => {
  const text = "héllo ".repeat(30000);
  const reader = new FrameReader(true);
  const wire = encodeFrame(text, 1, true);
  const out = [...reader.push(wire.subarray(0, 7)), ...reader.push(wire.subarray(7))];
  expect(out.map((frame) => frame.payload.toString())).toEqual([text]);

  const half = Buffer.from("abcdef");
  const parts = Buffer.concat([
    Buffer.from(encodeFrame(half.subarray(0, 3), 1, true).map((b, i) => (i === 0 ? b & 0x7f : b))),
    encodeFrame(half.subarray(3), 0, true),
  ]);
  expect(new FrameReader(true).push(parts).map((f) => f.payload.toString())).toEqual(["abcdef"]);

  expect(() => new FrameReader(true).push(encodeFrame("x", 1, false))).toThrow(/./);
  expect(new FrameReader(false).push(encodeFrame("x", 1, false))[0]?.payload.toString()).toBe("x");
  expect(() => new FrameReader(true, 10).push(encodeFrame("x".repeat(11), 1, true))).toThrow(/./);
  expect(new FrameReader(true, 10).push(encodeFrame("x".repeat(10), 1, true))).toHaveLength(1);
});

it("grants a Chrome tab only for an allowlisted origin; others are refused without a prompt", async () => {
  const { relay, token, port } = await started();
  await extension(relay, port, token);
  const link = new RelayLink(relay);
  const consumer = (allowed: string[]) =>
    new BrowserConsumer(
      "i",
      () => Promise.reject(new Error("no host")),
      { ...configuration({ chromeRelay: true }), allowedHosts: allowed },
      new BrowserSession(30000),
      undefined,
      async () => ["93.184.216.34"],
      { link, stateDir: undefined },
    );
  // The extension reports every tab as example.test.
  (relay as unknown as { request: Relay["request"] }).request = async (op) =>
    op === "tab" ? { title: "T", url: "https://example.test/x" } : {};
  const refused = consumer([]).invoke("o", "browser.tabs", { action: "attach", tab: "c7" });
  await expect(refused).rejects.toThrow(/not configured/);
  expect(link.mayAttach("c7")).toBe(false);
  // Control: the same tab with the origin allowlisted gets past consent and is granted.
  await consumer(["example.test"])
    .invoke("o", "browser.tabs", { action: "attach", tab: "c7" })
    .catch(() => undefined);
  expect(link.mayAttach("c7")).toBe(true);
});
