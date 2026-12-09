import { mkdtempSync, rmSync, statSync } from "node:fs";
import { request } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BrowserConsumer, configuration } from "../src/consumer.ts";
import {
  FrameReader,
  PROTOCOL,
  Relay,
  checkToken,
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

/** An extension that answers every request with `{}` and remembers them. */
function fakeExtension(socket: Socket) {
  const seen: Record<string, unknown>[] = [];
  const reader = new FrameReader(false);
  socket.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) {
      if (frame.opcode !== 1) continue;
      const message = JSON.parse(frame.payload.toString()) as Record<string, unknown>;
      seen.push(message);
      socket.write(encodeFrame(JSON.stringify({ id: message["id"], result: {} }), 1, true));
    }
  });
  return seen;
}

it("pairs once, keeps only the hash, and verifies a token against it", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-relay-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  expect(pairedHash(dir)).toBeUndefined();
  const token = pair(dir);
  const hash = pairedHash(dir) as string;
  expect(hash).toBe(hashToken(token));
  expect(hash).not.toContain(token);
  expect(checkToken(token, hash)).toBe(true);
  expect(checkToken(token.slice(0, -1) + (token.endsWith("0") ? "1" : "0"), hash)).toBe(false);
  expect(checkToken("", hash)).toBe(false);
  expect(statSync(join(dir, "relay-pairing.json")).mode & 0o077).toBe(0);
  // A new pairing replaces the old token.
  const next = pair(dir);
  expect(checkToken(token, pairedHash(dir) as string)).toBe(false);
  expect(checkToken(next, pairedHash(dir) as string)).toBe(true);
});

it("refuses a missing or wrong token and accepts the paired one", async () => {
  const { relay, token, port } = await started();
  expect((await connect(port, [PROTOCOL], { Origin: EXT })).status).toBe(401);
  expect((await connect(port, [PROTOCOL, "0".repeat(64)], { Origin: EXT })).status).toBe(401);
  expect((await connect(port, [token], { Origin: EXT })).status).toBe(401);
  expect(relay.connected).toBe(false);
  const ok = await connect(port, [PROTOCOL, token], { Origin: EXT });
  expect(ok.status).toBe(101);
  expect(relay.connected).toBe(true);
});

it("refuses an unpaired relay even with a well-formed token", async () => {
  const relay = new Relay(() => undefined, memoryPin());
  cleanup.push(() => relay.close());
  const port = await relay.listen(0);
  expect((await connect(port, [PROTOCOL, "a".repeat(64)], { Origin: EXT })).status).toBe(401);
});

it("refuses a non-loopback Host or a web page Origin and accepts loopback and an extension", async () => {
  const { token, port } = await started();
  const proto = [PROTOCOL, token];
  expect((await connect(port, proto, { Host: `evil.example:${port}` })).status).toBe(403);
  expect((await connect(port, proto, { Host: "127.0.0.1:1" })).status).toBe(403);
  expect((await connect(port, proto, { Origin: "https://evil.example" })).status).toBe(403);
  expect((await connect(port, proto, { Origin: "http://127.0.0.1" })).status).toBe(403);
  expect((await connect(port, proto, { Host: `localhost:${port}`, Origin: EXT })).status).toBe(101);
});

it("pins the first extension id after pairing, refuses others and a missing Origin, and re-pairing resets", async () => {
  const { dir, token, port } = await started();
  const other = `chrome-extension://${"b".repeat(32)}`;
  expect((await connect(port, [PROTOCOL, token])).status).toBe(403);
  expect((await connect(port, [PROTOCOL, token], { Origin: EXT })).status).toBe(101);
  expect((await connect(port, [PROTOCOL, token], { Origin: other })).status).toBe(403);
  // Control: the paired id still connects.
  expect((await connect(port, [PROTOCOL, token], { Origin: EXT })).status).toBe(101);
  // A new pairing forgets the id, so the next extension to present the new token is pinned.
  const next = pair(dir);
  expect((await connect(port, [PROTOCOL, next], { Origin: other })).status).toBe(101);
  expect((await connect(port, [PROTOCOL, next], { Origin: EXT })).status).toBe(403);
});

it("round-trips requests with a fake extension and a newer connection replaces the older", async () => {
  const { relay, token, port } = await started();
  const first = await connect(port, [PROTOCOL, token], { Origin: EXT });
  const seen = fakeExtension(first.socket as Socket);
  expect(await relay.request("tabs")).toEqual({});
  expect(seen[0]).toMatchObject({ op: "tabs" });
  const second = await connect(port, [PROTOCOL, token], { Origin: EXT });
  fakeExtension(second.socket as Socket);
  expect(await relay.request("tabs")).toEqual({});
  expect(seen.length).toBe(1);
});

it("frames: masked, fragmented, split across chunks, large, and refuses unmasked and oversized input", () => {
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
  const ext = fakeExtension(
    (await connect(port, [PROTOCOL, token], { Origin: EXT })).socket as Socket,
  );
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
  expect(ext).toBeDefined();
});
