import { expect, it } from "vitest";
import {
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcEnvelope,
  type RpcId,
} from "../../../protocol/src/rpc-envelope.ts";
import { initializeCurrentMcp, type CurrentMcpTransport } from "./current-lifecycle.ts";
import {
  createStatelessHttpTransport,
  type StatelessHttpTransportLimits,
} from "./streamable-http-transport.ts";
import { CurrentMcpCatalogue, type CurrentMcpCatalogueScope } from "./tool-catalogue.ts";

const encoder = new TextEncoder();
const LIMITS: StatelessHttpTransportLimits = {
  maxResponseBytes: 1_000_000,
  maxSseEventBytes: 1_000_000,
  maxSseLineBytes: 500_000,
  maxQueuedFrames: 16,
  maxQueuedBytes: 2_000_000,
  maxReceivedFrames: 128,
  maxReceivedBytes: 2_000_000,
  maxActiveRequests: 8,
  maxLifetimeMs: 10_000,
};
const INIT_RESULT = {
  protocolVersion: "2025-11-25",
  serverInfo: { name: "🛰 local-server", version: "1.0" },
  capabilities: { tools: {} },
};

function transport(
  fetch: typeof globalThis.fetch,
  signal: AbortSignal,
  isCurrentAuthority: () => boolean = () => true,
  limits: StatelessHttpTransportLimits = LIMITS,
): CurrentMcpTransport {
  return createStatelessHttpTransport({
    protocolVersion: "2025-11-25",
    endpoint: "http://127.0.0.1:43123/mcp",
    fetch,
    signal,
    isCurrentAuthority,
    limits,
  });
}

function request(init: RequestInit | undefined): ReturnType<typeof parseRpcEnvelope> {
  if (!init) throw new TypeError("expected POST options");
  expect(init.method).toBe("POST");
  expect(init.redirect).toBe("error");
  expect(init.credentials).toBe("omit");
  expect(new Headers(init.headers).get("mcp-protocol-version")).toBe("2025-11-25");
  if (typeof init.body !== "string") throw new TypeError("expected a JSON request body");
  return parseRpcEnvelope(encoder.encode(init.body));
}

function sse(frame: Uint8Array): string {
  return (
    JSON.stringify(JSON.parse(wireJson(frame)) as unknown, null, 2)
      .split("\n")
      .map((line) => "data: " + line + "\r\n")
      .join("") + "\r\n"
  );
}

function wireJson(frame: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(frame);
  if (!text.endsWith("\n")) throw new TypeError("expected one encoded wire frame");
  return text.slice(0, -1);
}

function enqueueSplit(controller: ReadableStreamDefaultController<Uint8Array>, text: string): void {
  const bytes = encoder.encode(text);
  controller.enqueue(bytes.slice(0, 1));
  const emoji = encoder.encode("🛰");
  let split = -1;
  for (let index = 0; index <= bytes.length - emoji.length; index++) {
    if (emoji.every((byte, offset) => bytes[index + offset] === byte)) {
      split = index + 1;
      break;
    }
  }
  if (split > 1 && split < bytes.length) {
    controller.enqueue(bytes.slice(1, split));
    controller.enqueue(bytes.slice(split));
  } else if (bytes.length > 1) {
    controller.enqueue(bytes.slice(1));
  }
}

function scope(
  signal: AbortSignal,
  createTransport: CurrentMcpCatalogueScope["createTransport"],
  isCurrentAuthority: () => boolean = () => true,
): CurrentMcpCatalogueScope {
  return {
    source: "local-mcp",
    context: "test-context",
    account: "anonymous",
    version: "trusted-version",
    generation: 1,
    enabled: true,
    signal,
    isCurrentAuthority,
    createTransport,
  };
}

interface TestRoute {
  readonly method: "initialize" | "tools/list";
  readonly requestId: RpcId;
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
  closed: boolean;
}

function responseRoute(routes: ReadonlyMap<string, TestRoute>, message: RpcEnvelope): TestRoute {
  if (message.kind !== "response") throw new TypeError("expected a client response");
  const route = routes.get(String(message.id));
  if (!route) throw new Error("client answered an unknown server request");
  expect(route.closed).toBe(false);
  expect(message).toMatchObject({ result: {} });
  return route;
}

it("anonymous loopback HTTP transport completes initialization and catalogue listing over concurrent SSE response posts", async () => {
  const routes = new Map<string, TestRoute>();
  const answeredMethods: string[] = [];
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    const message = request(init);
    const headers = new Headers(init?.headers);
    expect(headers.get("accept")).toBe("application/json, text/event-stream");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("cookie")).toBe(false);
    if (message.kind === "response") {
      const route = responseRoute(routes, message);
      answeredMethods.push(route.method);
      const accepted = new Response(null, { status: 202 });
      const result =
        route.method === "initialize"
          ? encodeRpcResponse(route.requestId, { result: INIT_RESULT })
          : encodeRpcResponse(route.requestId, {
              result: { tools: [{ name: "local-tool", inputSchema: { type: "object" } }] },
            });
      enqueueSplit(route.controller, sse(result));
      route.controller.close();
      route.closed = true;
      return accepted;
    }
    if (message.kind === "notification") return new Response(null, { status: 202 });
    if (
      message.kind !== "request" ||
      (message.method !== "initialize" && message.method !== "tools/list")
    ) {
      throw new Error("unexpected request in catalogue control");
    }

    const pingId = "server-ping-" + String(routes.size + 1);
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        enqueueSplit(
          value,
          ": bounded priming comment\r\n\r\n" + sse(encodeRpcRequest("ping", pingId)),
        );
      },
    });
    routes.set(pingId, {
      method: message.method,
      requestId: message.id,
      controller,
      closed: false,
    });
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "mcp-protocol-version": "2025-11-25",
      },
    });
  };

  const abort = new AbortController();
  const catalogue = new CurrentMcpCatalogue("tools");
  try {
    const entries = await catalogue.enable(
      scope(abort.signal, (signal) => transport(fetch, signal)),
    );
    expect(entries.map((entry) => entry.descriptor["name"])).toEqual(["local-tool"]);
    expect(answeredMethods).toEqual(["initialize", "tools/list"]);
    expect([...routes.values()].map(({ method, closed }) => ({ method, closed }))).toEqual([
      { method: "initialize", closed: true },
      { method: "tools/list", closed: true },
    ]);
  } finally {
    catalogue.disable();
  }
});

it("anonymous loopback HTTP transport fences revoked and closed work", async () => {
  let fetchCalls = 0;
  let cancelCount = 0;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const responseAccepted = deferred<void>();
  let authorized = true;
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    fetchCalls++;
    const message = request(init);
    if (message.kind === "response") return new Response(null, { status: 202 });
    if (message.kind === "notification") return new Response(null, { status: 202 });
    if (message.kind !== "request") throw new Error("expected initialization request");
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        enqueueSplit(value, sse(encodeRpcRequest("ping", "waiting-ping")));
      },
      cancel() {
        cancelCount++;
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const abort = new AbortController();
  const catalogue = new CurrentMcpCatalogue("tools");
  const enabled = catalogue.enable(
    scope(
      abort.signal,
      (signal) => {
        const real = transport(fetch, signal);
        return {
          send(frame) {
            const message = parseRpcEnvelope(frame);
            const sent = real.send(frame);
            if (message.kind === "response") {
              return sent.then(() => {
                responseAccepted.resolve();
                return undefined;
              });
            }
            return sent;
          },
          receive: () => real.receive(),
          close: () => real.close(),
        };
      },
      () => authorized,
    ),
  );
  await responseAccepted.promise;
  authorized = false;
  abort.abort(new Error("authority revoked"));
  await expect(enabled).rejects.toThrow("authority revoked");
  expect(fetchCalls).toBe(2);
  expect(cancelCount).toBe(1);
  expect(catalogue.entries).toBeUndefined();
  expect(() =>
    controller.enqueue(encoder.encode(sse(encodeRpcResponse("late", { result: {} })))),
  ).toThrow(/closed/i);
  catalogue.disable();

  let closeFetches = 0;
  const receiveEntered = deferred<void>();
  const closeFetch: typeof globalThis.fetch = async (_input, init) => {
    closeFetches++;
    request(init);
    return new Response(new ReadableStream<Uint8Array>({ start() {} }), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
  const closeAbort = new AbortController();
  const real = transport(closeFetch, closeAbort.signal);
  const observing: CurrentMcpTransport = {
    send: (frame) => real.send(frame),
    receive() {
      receiveEntered.resolve();
      return real.receive();
    },
    close: () => real.close(),
  };
  const initializing = initializeCurrentMcp(observing, { timeoutMs: 1_000 });
  await receiveEntered.promise;
  real.close();
  await expect(initializing).rejects.toThrow("MCP HTTP transport closed");
  expect(closeFetches).toBe(1);
});

it("anonymous loopback HTTP transport rejects redirects, sessions and invalid responses without follow-up", async () => {
  const validJson: typeof globalThis.fetch = async (_input, init) => {
    const message = request(init);
    if (message.kind === "request") {
      return new Response(
        JSON.stringify(
          JSON.parse(wireJson(encodeRpcResponse(message.id, { result: INIT_RESULT }))) as unknown,
          null,
          2,
        ),
        { status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
      );
    }
    return new Response(null, { status: 202 });
  };
  const valid = await initializeCurrentMcp(transport(validJson, new AbortController().signal), {
    timeoutMs: 1_000,
  });
  expect(valid.serverInfo.name).toBe("🛰 local-server");

  const rejectOne = async (
    fetch: typeof globalThis.fetch,
    expectedError: string | RegExp,
    limits: StatelessHttpTransportLimits = LIMITS,
  ) => {
    let calls = 0;
    const counted: typeof globalThis.fetch = async (input, init) => {
      calls++;
      return fetch(input, init);
    };
    await expect(
      initializeCurrentMcp(
        transport(counted, new AbortController().signal, () => true, limits),
        { timeoutMs: 1_000 },
      ),
    ).rejects.toThrow(expectedError);
    expect(calls).toBe(1);
  };
  await rejectOne(
    async () => new Response(null, { status: 302 }),
    "MCP HTTP request did not receive a 200 response",
  );
  await rejectOne(async (_input, init) => {
    const message = request(init);
    if (message.kind !== "request") throw new Error("expected initialization");
    return new Response(wireJson(encodeRpcResponse(message.id, { result: INIT_RESULT })), {
      status: 200,
      headers: { "content-type": "application/json", "mcp-session-id": "issued-session" },
    });
  }, "MCP HTTP server issued an unsupported session ID");
  await rejectOne(
    async () => new Response("{}", { status: 200, headers: { "content-type": "text/plain" } }),
    "MCP HTTP server returned an unsupported response media type",
  );
  await rejectOne(async (_input, init) => {
    const message = request(init);
    if (message.kind !== "request") throw new Error("expected initialization");
    return new Response(wireJson(encodeRpcResponse("wrong-id", { result: INIT_RESULT })), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }, "MCP HTTP response ID was unsolicited, duplicate, or mismatched");
  await rejectOne(
    async () => new Response(null, { status: 202 }),
    "MCP HTTP request did not receive a 200 response",
  );
  await rejectOne(async (_input, init) => {
    const message = request(init);
    if (message.kind !== "request") throw new Error("expected initialization");
    const duplicateId = wireJson(encodeRpcResponse(message.id, { result: INIT_RESULT })).replace(
      '"id":',
      '"id":"duplicate","id":',
    );
    return new Response(duplicateId, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }, /invalid (control frame|JSON-RPC envelope)/);
  await rejectOne(async (_input, init) => {
    const message = request(init);
    if (message.kind !== "request") throw new Error("expected initialization");
    return new Response(
      '{"jsonrpc":"2.0","id":' + JSON.stringify(message.id) + ',"result":{"notFinite":1e999}}',
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }, /invalid (control frame|JSON-RPC envelope)/);
  for (const malformedToken of ["1 2", "t rue"]) {
    for (const contentType of ["application/json", "text/event-stream"]) {
      await rejectOne(async (_input, init) => {
        const message = request(init);
        if (message.kind !== "request") throw new Error("expected initialization");
        const json = wireJson(encodeRpcResponse(message.id, { result: INIT_RESULT })).replace(
          '"capabilities":',
          '"malformed":' + malformedToken + ',"capabilities":',
        );
        return new Response(contentType === "application/json" ? json : "data: " + json + "\n\n", {
          status: 200,
          headers: { "content-type": contentType },
        });
      }, /JSON/);
    }
  }
  let unfinishedCommentCancelled = 0;
  await rejectOne(
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(":" + "x".repeat(32)));
          },
          cancel() {
            unfinishedCommentCancelled++;
            return deferred<void>().promise;
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      ),
    "MCP HTTP SSE line or event exceeded its byte limit",
    { ...LIMITS, maxSseLineBytes: 16, maxSseEventBytes: 32 },
  );
  expect(unfinishedCommentCancelled).toBe(1);

  let acknowledgementCalls = 0;
  const nonemptyAcknowledgement: typeof globalThis.fetch = async (_input, init) => {
    acknowledgementCalls++;
    const message = request(init);
    if (message.kind === "request") {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            enqueueSplit(controller, sse(encodeRpcRequest("ping", "ack-ping")));
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }
    return new Response("not empty", { status: 202 });
  };
  await expect(
    initializeCurrentMcp(transport(nonemptyAcknowledgement, new AbortController().signal), {
      timeoutMs: 1_000,
    }),
  ).rejects.toThrow("MCP HTTP 202 acknowledgement had a nonempty body");
  expect(acknowledgementCalls).toBe(2);

  let retainedFetches = 0;
  let retainedCancelled = 0;
  const retainedFetch: typeof globalThis.fetch = async (_input, init) => {
    retainedFetches++;
    const message = request(init);
    if (message.kind !== "request") throw new Error("expected a client request");
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          enqueueSplit(controller, sse(encodeRpcResponse(message.id, { result: {} })));
        },
        cancel() {
          retainedCancelled++;
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };
  const retained = transport(retainedFetch, new AbortController().signal, () => true, {
    ...LIMITS,
    maxActiveRequests: 1,
  });
  await retained.send(encodeRpcRequest("test", "first"));
  expect(parseRpcEnvelope(await retained.receive()).kind).toBe("response");
  await expect(retained.send(encodeRpcRequest("test", "second"))).rejects.toThrow(
    "MCP HTTP transport exceeded or reused its active request IDs",
  );
  expect(retainedFetches).toBe(1);
  expect(retainedCancelled).toBe(1);
});

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
