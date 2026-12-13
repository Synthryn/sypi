import { once } from "node:events";
import { connect, type Socket } from "node:net";
import { setImmediate as turn } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { fakeGateway, type FakeGateway } from "./gateway-server.ts";

/** One masked text frame, as a client sends it. */
function clientFrame(text: string): Buffer {
  const body = Buffer.from(text);
  const mask = Buffer.from([1, 2, 3, 4]);
  return Buffer.concat([
    Buffer.from([0x81, 0x80 | body.length]),
    mask,
    body.map((byte, index) => byte ^ (mask[index % 4] ?? 0)),
  ]);
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let tries = 0; !check(); tries++) {
    if (tries > 200) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

let gateway: FakeGateway | undefined;
let client: Socket | undefined;
afterEach(async () => {
  client?.destroy();
  await gateway?.close();
});

/** A raw client past the upgrade, holding everything the server sent it. */
async function linked(): Promise<{ socket: Socket; bytes: () => Buffer; ended: Promise<unknown> }> {
  gateway = await fakeGateway();
  const { port } = new URL(gateway.url);
  // Half-open, so the client can still write after the server ends its side.
  const socket = connect({ port: Number(port), host: "127.0.0.1", allowHalfOpen: true });
  const ended = once(socket, "end");
  client = socket;
  let bytes = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => (bytes = Buffer.concat([bytes, chunk])));
  socket.write(
    "GET / HTTP/1.1\r\nHost: gateway\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
  );
  await until(() => bytes.includes('"heartbeat_interval"'), "the hello");
  return { socket, bytes: () => bytes, ended };
}

describe("the fake Gateway after it hangs up", () => {
  it("does not answer a heartbeat that arrives after its close frame", async () => {
    const { socket, bytes, ended } = await linked();
    const sent = bytes().length;
    gateway?.hangUp(4004);
    await ended;
    socket.write(clientFrame(JSON.stringify({ op: 1, d: null })));
    await until(() => gateway?.received.length === 1, "the heartbeat");
    // A write after end fails on the next tick; let it surface inside this test.
    await turn();
    expect(bytes().subarray(sent)).toEqual(Buffer.from([0x88, 2, 4004 >> 8, 4004 & 255]));
  });

  it("drops a push and a second hang-up on a link it already ended", async () => {
    const { bytes, ended } = await linked();
    const sent = bytes().length;
    gateway?.hangUp(4004);
    gateway?.push({ op: 0, t: "MESSAGE_CREATE", s: 1, d: {} });
    gateway?.hangUp(4000);
    await ended;
    await turn();
    expect(bytes().subarray(sent)).toEqual(Buffer.from([0x88, 2, 4004 >> 8, 4004 & 255]));
  });
});
