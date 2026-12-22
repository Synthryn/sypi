import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import {
  ResponsesSockets,
  socketSession,
  type SocketTarget,
} from "../../../../../packages/runtime/src/providers/_dialects/responses-socket.ts";
import {
  retryingFetch,
  type RetryGuards,
} from "../../../../../packages/runtime/src/providers/_shared/transient-retry.ts";

const OPENAI = "https://api.openai.com/v1/responses";

interface Conn {
  readonly socket: Socket;
  readonly closeCode: Promise<number>;
  send(event: object): void;
  close(code: number): void;
}
interface Fake {
  url: string;
  readonly creates: Record<string, unknown>[];
  upgrades: number;
  readonly conns: Conn[];
  stop(): Promise<void>;
}

const frame = (opcode: number, payload: Buffer) =>
  Buffer.concat([
    payload.length < 126
      ? Buffer.from([0x80 | opcode, payload.length])
      : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 255]),
    payload,
  ]);

/** A WebSocket server that answers each `response.create` through `onCreate`; the first `refuse` upgrades get a 403. */
async function server(
  onCreate: (create: Record<string, unknown>, conn: Conn, n: number) => void,
  refuse = 0,
): Promise<Fake> {
  const fake: Fake = { url: "", creates: [], upgrades: 0, conns: [], stop: async () => {} };
  const http: Server = createServer();
  // A refused upgrade stays half-open until the client lets go, which close() would wait seconds for.
  const accepted = new Set<Socket>();
  http.on("connection", (socket) => accepted.add(socket));
  http.on("upgrade", (request, socket: Socket) => {
    fake.upgrades++;
    if (fake.upgrades <= refuse) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let resolveCode!: (code: number) => void;
    const closeCode = new Promise<number>((resolve) => (resolveCode = resolve));
    const conn: Conn = {
      socket,
      closeCode,
      send: (event) => socket.write(frame(1, Buffer.from(JSON.stringify(event)))),
      close: (code) => socket.write(frame(8, Buffer.from([code >> 8, code & 255]))),
    };
    fake.conns.push(conn);
    let pending: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (pending.length < 2) return;
        let length = (pending.at(1) ?? 0) & 127;
        let at = 2;
        if (length === 126) {
          length = pending.readUInt16BE(2);
          at = 4;
        }
        if (pending.length < at + 4 + length) return;
        const opcode = (pending.at(0) ?? 0) & 15;
        const mask = pending.subarray(at, at + 4);
        const data = Buffer.from(
          Uint8Array.from(
            pending.subarray(at + 4, at + 4 + length),
            (byte, i) => byte ^ (mask.at(i % 4) ?? 0),
          ),
        );
        pending = pending.subarray(at + 4 + length);
        if (opcode === 8) {
          resolveCode(data.length >= 2 ? data.readUInt16BE(0) : 1005);
          socket.end(frame(8, data));
          return;
        }
        const create = JSON.parse(data.toString()) as Record<string, unknown>;
        fake.creates.push(create);
        onCreate(create, conn, fake.creates.length);
      }
    });
    socket.on("close", () => resolveCode(1006));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  fake.url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`;
  fake.stop = async () => {
    for (const socket of accepted) socket.destroy();
    await new Promise((resolve) => http.close(resolve));
  };
  return fake;
}

const done = (id: string, text: string) => [
  {
    type: "response.output_item.done",
    item: { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
  },
  { type: "response.completed", response: { id } },
];
const answer = (id: string) => (_create: unknown, conn: Conn) => {
  for (const event of done(id, "ok")) conn.send(event);
};

const user = (text: string) => ({ type: "message", role: "user", content: text });
const reply = { type: "message", role: "assistant", content: "ok" };
const request = (input: unknown[], model = "gpt-5") =>
  JSON.stringify({ model, stream: true, store: false, input });

let sseCalls = 0;
const sse: typeof fetch = async () => {
  sseCalls++;
  return new Response('data: {"type":"response.completed","response":{"id":"sse"}}\n\n');
};
const target = (socketUrl: string, over: Partial<SocketTarget> = {}): SocketTarget => ({
  provider: "responses",
  accountId: "acct",
  oauth: false,
  generation: 1,
  url: OPENAI,
  socketUrl,
  ...over,
});
const post = (
  send: typeof fetch,
  body: string,
  signal?: AbortSignal,
  url: string | URL | Request = OPENAI,
) =>
  socketSession.run("s1", () =>
    send(url, {
      method: "POST",
      body,
      headers: { authorization: "Bearer k" },
      ...(signal ? { signal } : {}),
    }),
  );

let fake: Fake | undefined;
let sockets = new ResponsesSockets();
afterEach(async () => {
  sockets.set(false);
  sockets = new ResponsesSockets();
  sseCalls = 0;
  await fake?.stop();
  fake = undefined;
});

const text = async (response: Response) => response.text();

it("with the setting off no upgrade is attempted", async () => {
  fake = await server(answer("r1"));
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  expect(fake.upgrades).toBe(0);
  expect(sseCalls).toBe(1);
});

it("an append-only conversation reuses one socket and sends only the new input", async () => {
  sockets.set(true);
  fake = await server(answer("r1"));
  const send = sockets.fetch(target(fake.url), sse);
  expect(await text(await post(send, request([user("a")])))).toContain("response.completed");
  await text(await post(send, request([user("a"), reply, user("b")])));
  expect(fake.upgrades).toBe(1);
  expect(fake.creates[1]).toMatchObject({ previous_response_id: "r1", input: [user("b")] });
  expect(fake.creates).toHaveLength(2);
  for (const create of fake.creates) expect(create["store"]).not.toBe(true);
  expect(fake.creates[0]).not.toHaveProperty("previous_response_id");
  expect(sseCalls).toBe(0);
});

it("a mutated history is sent in full without an anchor", async () => {
  sockets.set(true);
  fake = await server(answer("r1"));
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  await text(await post(send, request([user("changed"), reply, user("b")])));
  expect(fake.creates[1]).not.toHaveProperty("previous_response_id");
  expect(fake.creates.at(1)?.["input"]).toHaveLength(3);
});

it("two refused upgrades end socket use; one refusal does not", async () => {
  sockets.set(true);
  fake = await server(answer("r1"), 2);
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  await text(await post(send, request([user("a")])));
  expect(sseCalls).toBe(2);
  await text(await post(send, request([user("a")])));
  expect(fake.upgrades).toBe(2);
  expect(sseCalls).toBe(3);
  await fake.stop();
  sockets.close();

  fake = await server(answer("r1"), 1);
  const once = sockets.fetch(target(fake.url), sse);
  sseCalls = 0;
  await text(await post(once, request([user("a")])));
  await text(await post(once, request([user("a")])));
  expect(fake.upgrades).toBe(2);
  expect(sseCalls).toBe(1);
  expect(fake.creates).toHaveLength(1);
});

it("a close after the first delta names provider, model and code; one create was sent", async () => {
  sockets.set(true);
  fake = await server((_create, conn) => {
    conn.send({ type: "response.output_text.delta", delta: "x" });
    conn.close(1011);
  });
  const send = sockets.fetch(target(fake.url), sse);
  const response = await post(send, request([user("a")]));
  await expect(text(response)).rejects.toThrow(/`responses`.*`gpt-5`.*1011/u);
  expect(fake.creates).toHaveLength(1);
  expect(sseCalls).toBe(0);
});

it("previous_response_not_found is answered by one full replay in the same turn", async () => {
  sockets.set(true);
  fake = await server((create, conn, n) => {
    if (n === 2 && create["previous_response_id"])
      conn.send({
        type: "error",
        status: 400,
        // https://developers.openai.com/api/docs/guides/websocket-mode#errors-to-handle
        error: { type: "invalid_request_error", code: "previous_response_not_found" },
      });
    else for (const event of done(`r${n}`, "ok")) conn.send(event);
  });
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  const body = await text(await post(send, request([user("a"), reply, user("b")])));
  expect(body).toContain("response.completed");
  expect(body).not.toContain("previous_response_not_found");
  expect(fake.creates).toHaveLength(3);
  expect(fake.creates[2]).not.toHaveProperty("previous_response_id");
  expect(fake.creates.at(2)?.["input"]).toHaveLength(3);
});

it("another provider or endpoint stays on SSE", async () => {
  sockets.set(true);
  fake = await server(answer("r1"));
  const azure = sockets.fetch(target(fake.url, { provider: "azure" }), sse);
  await text(await post(azure, request([user("a")])));
  const custom = sockets.fetch(target(fake.url, { url: "https://example.test/v1/responses" }), sse);
  await text(
    await post(custom, request([user("a")]), undefined, "https://example.test/v1/responses"),
  );
  const plan = sockets.fetch(target(fake.url, { oauth: true }), sse);
  await text(await post(plan, request([user("a")])));
  expect(fake.upgrades).toBe(0);
  expect(sseCalls).toBe(3);
});

it("a silent socket after the send is stopped by the idle wait, with one create", async () => {
  sockets.set(true);
  let created!: () => void;
  const sent = new Promise<void>((resolve) => (created = resolve));
  fake = await server(() => created());
  const guards: RetryGuards = {
    stall: () => ({ firstEventMs: 5000, idleMs: 150 }),
    oversizeBytes: 0,
  };
  const wrapped = retryingFetch(
    {
      fetcher: sockets.fetch(target(fake.url), sse),
      providerId: "responses",
      selection: { model: "gpt-5" },
    },
    () => ({ maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1 }),
    guards,
  );
  // The idle wait runs on fake time, so it cannot fire before the server has the request.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const posted = post(wrapped, request([user("a")]));
    void posted.catch(() => undefined);
    await sent;
    await vi.advanceTimersByTimeAsync(150);
    await expect(posted).rejects.toThrow(/providers\.streamIdleTimeoutSeconds/u);
  } finally {
    vi.useRealTimers();
  }
  expect(fake.creates).toHaveLength(1);
});

it("an abort closes the socket and the next turn replays in full; an abort before open counts for nothing", async () => {
  sockets.set(true);
  fake = await server((_create, conn, n) => {
    if (n === 2) conn.send({ type: "response.output_text.delta", delta: "x" });
    else for (const event of done(`r${n}`, "ok")) conn.send(event);
  });
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  const abort = new AbortController();
  const response = await post(send, request([user("a"), reply, user("b")]), abort.signal);
  if (!response.body) throw new Error("the reply has no body");
  const reader = response.body.getReader();
  await reader.read();
  abort.abort(new Error("cancelled"));
  await expect(reader.read()).rejects.toThrow("cancelled");
  expect(await fake.conns.at(0)?.closeCode).toBeLessThan(2000);
  await text(await post(send, request([user("a"), reply, user("b")])));
  expect(fake.upgrades).toBe(2);
  expect(fake.creates[2]).not.toHaveProperty("previous_response_id");

  sockets.set(false);
  sockets.set(true);
  const early = new AbortController();
  early.abort(new Error("early"));
  for (let n = 0; n < 2; n++)
    await expect(post(send, request([user("z")]), early.signal)).rejects.toThrow("early");
  const before = fake.upgrades;
  await text(await post(send, request([user("z")])));
  expect(fake.upgrades).toBe(before + 1);
  expect(sseCalls).toBe(0);
});

it("another account or key closes the old socket and starts a full replay", async () => {
  sockets.set(true);
  fake = await server(answer("r1"));
  await text(await post(sockets.fetch(target(fake.url), sse), request([user("a")])));
  const next = sockets.fetch(target(fake.url, { generation: 2 }), sse);
  await text(await post(next, request([user("a"), reply, user("b")])));
  expect(fake.upgrades).toBe(2);
  expect(await fake.conns.at(0)?.closeCode).toBeLessThan(2000);
  expect(fake.creates[1]).not.toHaveProperty("previous_response_id");
  const other = sockets.fetch(target(fake.url, { accountId: "other" }), sse);
  await text(await post(other, request([user("a"), reply, user("b"), reply, user("c")])));
  expect(fake.upgrades).toBe(3);
  expect(fake.creates[2]).not.toHaveProperty("previous_response_id");
});

it("a request made while another is in flight goes over SSE and leaves the anchor alone", async () => {
  sockets.set(true);
  let arrived!: (conn: Conn) => void;
  const held = new Promise<Conn>((resolve) => (arrived = resolve));
  fake = await server((_create, conn, n) => {
    if (n === 2) arrived(conn);
    else for (const event of done(`r${n}`, "ok")) conn.send(event);
  });
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  const first = await post(send, request([user("a"), reply, user("b")]));
  const second = await post(send, request([user("side")]));
  expect(await text(second)).toContain("sse");
  expect(sseCalls).toBe(1);
  const conn = await held;
  for (const event of done("r2", "ok")) conn.send(event);
  await text(first);
  await text(await post(send, request([user("a"), reply, user("b"), reply, user("c")])));
  expect(fake.creates[2]).toMatchObject({ previous_response_id: "r2" });
  expect(fake.upgrades).toBe(1);
});

it("one application's sockets outlive another application's close and setting change", async () => {
  fake = await server(answer("r1"));
  const other = new ResponsesSockets();
  sockets.set(true);
  other.set(true);
  await text(await post(sockets.fetch(target(fake.url), sse), request([user("a")])));
  await text(await post(other.fetch(target(fake.url), sse), request([user("a")])));
  expect(fake.upgrades).toBe(2);
  other.close();
  other.set(false);
  expect(await fake.conns.at(1)?.closeCode).toBeLessThan(2000);
  await text(
    await post(sockets.fetch(target(fake.url), sse), request([user("a"), reply, user("b")])),
  );
  expect(fake.upgrades).toBe(2);
  expect(fake.creates[2]).toMatchObject({ previous_response_id: "r1" });
  await text(await post(other.fetch(target(fake.url), sse), request([user("a")])));
  expect(sseCalls).toBe(1);
});

it("turning sockets off closes an open socket and the next request goes over SSE", async () => {
  sockets.set(true);
  fake = await server(answer("r1"));
  const send = sockets.fetch(target(fake.url), sse);
  await text(await post(send, request([user("a")])));
  sockets.set(false);
  expect(await fake.conns.at(0)?.closeCode).toBeLessThan(2000);
  await text(await post(send, request([user("a"), reply, user("b")])));
  expect(sseCalls).toBe(1);
  expect(fake.creates).toHaveLength(1);
});

it("turning sockets off during a reply lets it finish, then closes its socket", async () => {
  sockets.set(true);
  let arrived!: (conn: Conn) => void;
  const held = new Promise<Conn>((resolve) => (arrived = resolve));
  fake = await server((_create, conn) => {
    conn.send({ type: "response.output_text.delta", delta: "x" });
    arrived(conn);
  });
  const response = await post(sockets.fetch(target(fake.url), sse), request([user("a")]));
  const conn = await held;
  sockets.set(false);
  for (const event of done("r1", "ok")) conn.send(event);
  expect(await text(response)).toContain('"response.completed"');
  expect(await conn.closeCode).toBeLessThan(2000);
});

it("closing the application mid-reply closes the busy socket and fails the reply", async () => {
  sockets.set(true);
  let arrived!: (conn: Conn) => void;
  const held = new Promise<Conn>((resolve) => (arrived = resolve));
  fake = await server((_create, conn) => {
    conn.send({ type: "response.output_text.delta", delta: "x" });
    arrived(conn);
  });
  const response = await post(sockets.fetch(target(fake.url), sse), request([user("a")]));
  const conn = await held;
  sockets.close();
  expect(await conn.closeCode).toBeLessThan(2000);
  await expect(text(response)).rejects.toThrow(/`gpt-5`.*closed mid-reply.*not sent again/u);
});
