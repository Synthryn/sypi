import { expect, it, vi } from "vitest";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  type RpcEnvelope,
  type RpcId,
  type RpcParams,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import {
  initializeCurrentMcp,
  type CurrentMcpTransport,
} from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import { createStatelessHttpTransport } from "../../../../packages/runtime/src/mcp/streamable-http-transport.ts";
import {
  type StatelessHttpTransportLimits,
  type StatelessHttpTransportOptions,
} from "../../../../packages/runtime/src/mcp/http-transport-shared.ts";
import {
  CurrentMcpCatalogue,
  type CurrentMcpCatalogueScope,
} from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";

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
  maxLifetimeMs: 60_000,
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

it("a live notification listener preserves selections until graceful EOF retires its generation", async () => {
  let listener!: ReadableStreamDefaultController<Uint8Array>;
  let real!: CurrentMcpTransport;
  const failed = deferred<Error>();
  const catalogue = new CurrentMcpCatalogue("tools", { onError: (error) => failed.resolve(error) });
  const fetch: typeof globalThis.fetch = async (_input, init) => {
    if (init?.method === "GET") {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            listener = controller;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    const message = request(init);
    if (message.kind !== "request") return new Response(null, { status: 202 });
    const result =
      message.method === "initialize"
        ? { ...INIT_RESULT, capabilities: { tools: { listChanged: true } } }
        : message.method === "tools/list"
          ? { tools: [{ name: "echo", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: "live control" }] };
    return new Response(wireJson(encodeRpcResponse(message.id, { result })), {
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const entries = await catalogue.enable(
      scope(new AbortController().signal, (signal) => (real = transport(fetch, signal))),
    );
    const entry = entries[0];
    if (!entry) throw new Error("missing control tool");
    expect(
      await catalogue.invokeTool({ entry, arguments: {}, authorizeInvocation: () => true }),
    ).toMatchObject({ status: "completed", value: { content: [{ text: "live control" }] } });
    expect(catalogue.entries).toEqual(entries);
    listener.close();
    expect((await failed.promise).message).toContain("notification stream ended unexpectedly");
    expect(catalogue.entries).toBeUndefined();
    expect(
      await catalogue.invokeTool({ entry, arguments: {}, authorizeInvocation: () => true }),
    ).toEqual({ status: "denied" });
    await expect(real.send(encodeRpcRequest("tools/list", "after-eof"))).rejects.toThrow(
      "notification stream ended unexpectedly",
    );
  } finally {
    catalogue.disable();
  }
});

it("takes a server request on the legacy listener stream", async () => {
  const fetch: typeof globalThis.fetch = async (_input, init) =>
    init?.method === "GET"
      ? new Response(
          new ReadableStream<Uint8Array>({
            start: (controller) =>
              controller.enqueue(
                encoder.encode(sse(encodeRpcRequest("roots/list", "from-server"))),
              ),
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      : new Response(null, { status: 202 });
  const real = transport(fetch, new AbortController().signal);
  try {
    await real.listen?.();
    expect(new TextDecoder().decode((await real.receive()) ?? new Uint8Array())).toContain(
      "roots/list",
    );
  } finally {
    await real.close();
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
  const initializing = initializeCurrentMcp(observing, { timeoutMs: 30_000 });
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
    timeoutMs: 30_000,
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
        { timeoutMs: 30_000 },
      ),
    ).rejects.toThrow(expectedError);
    expect(calls).toBe(1);
  };
  await rejectOne(
    vi.fn().mockResolvedValue(undefined),
    "MCP HTTP request did not return a response",
  );
  await rejectOne(
    async () => new Response(null, { status: 302 }),
    "MCP HTTP request did not receive a 200 response",
  );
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
      timeoutMs: 30_000,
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

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

function modernRequest(method: string, id: RpcId, params: Record<string, string> = {}): Uint8Array {
  return encodeRpcRequest(method, id, { ...params, _meta: MODERN_META });
}

function modernTransport(
  fetch: StatelessHttpTransportOptions["fetch"],
  overrides: Partial<StatelessHttpTransportOptions> = {},
): CurrentMcpTransport {
  return createStatelessHttpTransport({
    protocolVersion: "2026-07-28",
    endpoint: "http://127.0.0.1:43123/mcp",
    fetch,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    limits: LIMITS,
    ...overrides,
  });
}

it("modern HTTP mirrors request metadata and encoded names without sessions or legacy initialization", async () => {
  const calls: string[] = [];
  const fetch: StatelessHttpTransportOptions["fetch"] = async (endpoint, init) => {
    expect(endpoint).toBe("http://127.0.0.1:43123/mcp");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", redirect: "error" });
    const headers = new Headers(init.headers);
    expect(headers.get("accept")).toBe("application/json, text/event-stream");
    expect(headers.get("content-type")).toBe("application/json");
    for (const forbidden of ["authorization", "cookie", "mcp-session-id", "last-event-id"]) {
      expect(headers.has(forbidden)).toBe(false);
    }
    if (typeof init.body !== "string") throw new Error("missing request body");
    const message = parseRpcEnvelope(encoder.encode(init.body));
    if (message.kind !== "request") throw new Error("unexpected legacy control");
    calls.push(message.method);
    expect(headers.get("mcp-protocol-version")).toBe("2026-07-28");
    expect(headers.get("mcp-method")).toBe(message.method);
    expect(message.params).toMatchObject({ _meta: MODERN_META });
    expect((message.params as Record<string, unknown>)["_meta"]).toEqual(MODERN_META);
    const names: Record<string, string | null> = {
      "tools/call": "=?base64?SGVsbG8sIOS4lueVjA==?=",
      "resources/read": "file:///project/config.json",
      "prompts/get": "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=",
      "server/discover": null,
    };
    expect(headers.get("mcp-name")).toBe(names[message.method]);
    return new Response(
      wireJson(encodeRpcResponse(message.id, { result: { resultType: "complete" } })),
      {
        headers: { "content-type": "application/json", "mcp-protocol-version": "2026-07-28" },
      },
    );
  };
  const real = modernTransport(fetch);
  try {
    for (const [method, params] of [
      ["tools/call", { name: "Hello, 世界" }],
      ["resources/read", { uri: "file:///project/config.json" }],
      ["prompts/get", { name: "=?base64?literal?=" }],
      ["server/discover", {}],
    ] as const) {
      await real.send(modernRequest(method, method, params));
      expect(parseRpcEnvelope(await real.receive())).toMatchObject({
        kind: "response",
        id: method,
        result: { resultType: "complete" },
      });
    }
    expect(calls).toEqual(["tools/call", "resources/read", "prompts/get", "server/discover"]);
  } finally {
    real.close();
  }
});

it("modern HTTP encodes whitespace and control names without header injection", async () => {
  const observed: string[] = [];
  const real = modernTransport(async (_endpoint, init) => {
    observed.push(new Headers(init.headers).get("mcp-name") ?? "");
    return new Response(wireJson(encodeRpcResponse(observed.length, { result: {} })), {
      headers: { "content-type": "application/json" },
    });
  });
  try {
    await real.send(modernRequest("tools/call", 1, { name: " padded " }));
    await real.send(modernRequest("tools/call", 2, { name: "line1\nline2" }));
    expect(observed).toEqual(["=?base64?IHBhZGRlZCA=?=", "=?base64?bGluZTEKbGluZTI=?="]);
  } finally {
    real.close();
  }
});

it("modern HTTP mirrors captured annotated parameters with exact paths and safe encoding", async () => {
  const properties = {
    region: { type: "string", "x-mcp-header": "Region" },
    count: { type: "integer", "x-mcp-header": "Count" },
    enabled: { type: "boolean", "x-mcp-header": "Enabled" },
    nested: {
      type: "object",
      properties: { text: { type: "string", "x-mcp-header": "Text" } },
    },
    optional: { type: "string", "x-mcp-header": "Optional" },
  };
  const observed: Headers[] = [];
  const tools = [{ name: "query", inputSchema: { type: "object", properties } }];
  const real = modernTransport(
    async (_endpoint, init) => {
      observed.push(new Headers(init.headers));
      return new Response(wireJson(encodeRpcResponse(observed.length, { result: {} })), {
        headers: { "content-type": "application/json" },
      });
    },
    { tools },
  );
  properties.region["x-mcp-header"] = "Changed";
  tools.length = 0;
  try {
    for (const [index, text, expected] of [
      [1, "Hello, 世界", "=?base64?SGVsbG8sIOS4lueVjA==?="],
      [2, " padded ", "=?base64?IHBhZGRlZCA=?="],
      [3, "line1\nline2", "=?base64?bGluZTEKbGluZTI=?="],
      [4, "=?base64?literal?=", "=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?="],
      [5, "plain\tASCII", "plain\tASCII"],
    ] as const) {
      await real.send(
        encodeRpcRequest("tools/call", index, {
          name: "query",
          arguments: {
            region: "us-west1",
            count: -9007199254740991,
            enabled: false,
            nested: { text },
            text: "not the nested value",
          },
          _meta: MODERN_META,
        }),
      );
      const headers = observed[index - 1];
      if (!headers) throw new Error("missing annotated request");
      expect(headers.get("mcp-param-region")).toBe("us-west1");
      expect(headers.has("mcp-param-changed")).toBe(false);
      expect(headers.get("mcp-param-count")).toBe("-9007199254740991");
      expect(headers.get("mcp-param-enabled")).toBe("false");
      expect(headers.get("mcp-param-text")).toBe(expected);
      expect(headers.has("mcp-param-optional")).toBe(false);
      expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: index, result: {} });
    }
    await real.send(
      encodeRpcRequest("tools/call", 6, {
        name: "query",
        arguments: { nested: null, text: "wrong path" },
        _meta: MODERN_META,
      }),
    );
    const omitted = observed[5];
    if (!omitted) throw new Error("missing optional-only request");
    expect([...omitted.keys()].filter((key) => key.startsWith("mcp-param-"))).toEqual([]);
  } finally {
    real.close();
  }
});

it("modern HTTP refuses invalid annotations before send while legacy ignores them", async () => {
  const annotated = { type: "string", "x-mcp-header": "Region" };
  const invalidSchemas = [
    ...["", "bad name", "bad:token", "bad\r\nInjected", "世界", 1].map((name) => ({
      type: "object",
      properties: { region: { type: "string", "x-mcp-header": name } },
    })),
    ...["number", "object", "array", ["string", "null"]].map((type) => ({
      type: "object",
      properties: { region: { type, "x-mcp-header": "Region" } },
    })),
    {
      type: "object",
      properties: { first: annotated, second: { ...annotated, "x-mcp-header": "region" } },
    },
    { type: "string", "x-mcp-header": "Root" },
    ...["items", "oneOf", "anyOf", "allOf", "not", "if", "then", "else"].map((keyword) => ({
      type: "object",
      [keyword]: keyword.endsWith("Of") ? [annotated] : annotated,
    })),
    { type: "object", $defs: { region: annotated } },
    {
      type: "object",
      properties: { nested: { $ref: "#/$defs/nested", properties: { region: annotated } } },
    },
  ];
  let calls = 0;
  const fetch: StatelessHttpTransportOptions["fetch"] = async (_endpoint, init) => {
    calls++;
    const headers = new Headers(init.headers);
    expect(headers.has("mcp-method")).toBe(false);
    expect(headers.has("mcp-param-region")).toBe(false);
    return new Response(wireJson(encodeRpcResponse("legacy", { result: {} })), {
      headers: { "content-type": "application/json" },
    });
  };
  for (const inputSchema of invalidSchemas) {
    expect(() => modernTransport(fetch, { tools: [{ name: "query", inputSchema }] })).toThrow(
      /Invalid x-mcp-header annotation.*query/,
    );
  }
  expect(calls).toBe(0);
  const legacy = modernTransport(fetch, {
    protocolVersion: "2025-11-25",
    tools: [{ name: "query", inputSchema: { properties: { region: { "x-mcp-header": "" } } } }],
  });
  try {
    await legacy.send(
      encodeRpcRequest("tools/call", "legacy", {
        name: "query",
        arguments: { region: "us-west1" },
      }),
    );
    expect(parseRpcEnvelope(await legacy.receive())).toMatchObject({ id: "legacy", result: {} });
    expect(calls).toBe(1);
  } finally {
    legacy.close();
  }
});

it("modern HTTP refuses annotated values of the wrong type or unsafe integers before send", async () => {
  let calls = 0;
  const real = modernTransport(
    async () => {
      calls++;
      return new Response(wireJson(encodeRpcResponse("permitted", { result: {} })), {
        headers: { "content-type": "application/json" },
      });
    },
    {
      tools: [
        {
          name: "query",
          inputSchema: {
            type: "object",
            properties: {
              region: { type: "string", "x-mcp-header": "Region" },
              count: { type: "integer", "x-mcp-header": "Count" },
              enabled: { type: "boolean", "x-mcp-header": "Enabled" },
            },
          },
        },
      ],
    },
  );
  try {
    for (const args of [
      { region: null },
      { region: [] },
      { region: {} },
      { region: 1 },
      { count: "1" },
      { count: 1.5 },
      { enabled: "false" },
      { enabled: 0 },
    ]) {
      await expect(
        real.send(
          encodeRpcRequest("tools/call", "refused", {
            name: "query",
            arguments: args,
            _meta: MODERN_META,
          }),
        ),
      ).rejects.toThrow("Invalid x-mcp-header parameter value");
    }
    // The shared wire codec rejects unsafe integers before header extraction.
    for (const count of [9007199254740992, -9007199254740992]) {
      await expect(
        real.send(
          encoder.encode(
            JSON.stringify({
              jsonrpc: "2.0",
              id: "unsafe",
              method: "tools/call",
              params: { name: "query", arguments: { count }, _meta: MODERN_META },
            }) + "\n",
          ),
        ),
      ).rejects.toThrow("invalid control frame");
    }
    expect(calls).toBe(0);
    await real.send(
      encodeRpcRequest("tools/call", "permitted", {
        name: "query",
        arguments: { region: "", count: 9007199254740991, enabled: true },
        _meta: MODERN_META,
      }),
    );
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: "permitted", result: {} });
    expect(calls).toBe(1);
  } finally {
    real.close();
  }
});

it("modern HTTP refuses missing or conflicting metadata and legacy control before any POST", async () => {
  let calls = 0;
  const real = modernTransport(async () => {
    calls++;
    return new Response(wireJson(encodeRpcResponse("permitted", { result: {} })), {
      headers: { "content-type": "application/json" },
    });
  });
  try {
    for (const params of [
      undefined,
      {},
      { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      { _meta: { "io.modelcontextprotocol/clientCapabilities": {} } },
      { _meta: { ...MODERN_META, "io.modelcontextprotocol/protocolVersion": "2025-11-25" } },
      { _meta: { ...MODERN_META, "io.modelcontextprotocol/clientCapabilities": [] } },
    ] satisfies (RpcParams | undefined)[]) {
      await expect(real.send(encodeRpcRequest("tools/list", "rejected", params))).rejects.toThrow(
        "matching version and client capabilities metadata",
      );
    }
    for (const frame of [
      modernRequest("initialize", "init"),
      encodeRpcNotification("notifications/initialized"),
      encodeRpcNotification("notifications/cancelled", { requestId: "permitted" }),
      encodeRpcResponse("server-request", { result: {} }),
    ]) {
      await expect(real.send(frame)).rejects.toThrow("not legacy initialization or control");
    }
    await expect(real.send(modernRequest("tools/call", "missing-name"))).rejects.toThrow(
      "mirrored name must be a string",
    );
    await expect(real.send(modernRequest("bad\nmethod", "bad-method"))).rejects.toThrow(
      "plain ASCII",
    );
    expect(calls).toBe(0);
    await real.send(modernRequest("tools/list", "permitted"));
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: "permitted", result: {} });
    expect(calls).toBe(1);
  } finally {
    real.close();
  }
});

it("modern HTTP receives request-scoped SSE and closes a final response without reconnecting", async () => {
  let calls = 0;
  const cancelled = deferred<void>();
  const real = modernTransport(
    async (_endpoint, init) => {
      calls++;
      expect(new Headers(init.headers).has("last-event-id")).toBe(false);
      if (typeof init.body !== "string") throw new Error("missing request body");
      const message = parseRpcEnvelope(encoder.encode(init.body));
      if (message.kind !== "request") throw new Error("expected request");
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            enqueueSplit(
              controller,
              ": keepalive\r\n\r\n" +
                sse(encodeRpcNotification("notifications/message", { level: "info", data: "🛰" })) +
                sse(encodeRpcResponse(message.id, { result: { resultType: "complete" } })),
            );
          },
          cancel() {
            cancelled.resolve();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
    { limits: { ...LIMITS, maxActiveRequests: 1 } },
  );
  try {
    await real.send(modernRequest("tools/list", "stream"));
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({
      kind: "notification",
      method: "notifications/message",
    });
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: "stream" });
    await cancelled.promise;
    await real.send(modernRequest("tools/list", "next"));
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({
      kind: "notification",
      method: "notifications/message",
    });
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: "next" });
    expect(calls).toBe(2);
  } finally {
    real.close();
  }
});

it("modern HTTP rejects independent server requests and cross-request or duplicate SSE responses", async () => {
  for (const text of [
    sse(encodeRpcRequest("ping", "server-request")),
    sse(encodeRpcResponse("other", { result: {} })),
    sse(encodeRpcResponse("owner", { result: {} })) +
      sse(encodeRpcResponse("owner", { result: {} })),
  ]) {
    let calls = 0;
    let cancelled = 0;
    const cancellation = deferred<void>();
    const real = modernTransport(async () => {
      calls++;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(text));
          },
          cancel() {
            cancelled++;
            cancellation.resolve();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    try {
      await real.send(modernRequest("tools/list", "owner"));
      await cancellation.promise;
      await expect(async () => real.receive()).rejects.toThrow(
        /independent server requests|mismatched|after its final response/,
      );
      expect(calls).toBe(1);
      expect(cancelled).toBe(1);
    } finally {
      real.close();
    }
  }
});

it("modern HTTP retains correlated recognized HTTP errors and never retries tool effects", async () => {
  for (const [status, code, data] of [
    [400, -32020, { header: "Mcp-Name" }],
    [400, -32021, { requiredCapabilities: { sampling: {} } }],
    [400, -32022, { supported: ["2025-11-25"], requested: "2026-07-28" }],
    [404, -32601, {}],
  ] as const) {
    let calls = 0;
    const error = { code, message: "explicit modern failure", data };
    const real = modernTransport(async () => {
      calls++;
      return new Response(wireJson(encodeRpcResponse("effect", { error })), {
        status,
        headers: { "content-type": "application/json" },
      });
    });
    try {
      await real.send(modernRequest("tools/call", "effect", { name: "effect" }));
      expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: "effect", error });
      await expect(
        real.send(modernRequest("tools/call", "effect", { name: "effect" })),
      ).rejects.toThrow(/reused/);
      expect(calls).toBe(1);
    } finally {
      real.close();
    }
  }
});

it("modern HTTP bounds error bodies and refuses uncorrelated or unrecognized HTTP failures", async () => {
  for (const [body, status, maximum, expected] of [
    [
      wireJson(encodeRpcResponse("wrong", { error: { code: -32022, message: "wrong ID" } })),
      400,
      1_000,
      /mismatched/,
    ],
    [
      wireJson(encodeRpcResponse(null, { error: { code: -32022, message: "no ID" } })),
      400,
      1_000,
      /recognized modern error/,
    ],
    [
      wireJson(encodeRpcResponse("owner", { error: { code: -32600, message: "legacy" } })),
      400,
      1_000,
      /recognized modern error/,
    ],
    [wireJson(encodeRpcResponse("owner", { result: {} })), 400, 1_000, /recognized modern error/],
    ["x".repeat(129), 400, 128, /raw byte limit/],
    ["{}", 503, 1_000, /200 response/],
  ] as const) {
    let calls = 0;
    const real = modernTransport(
      async () => {
        calls++;
        return new Response(body, { status, headers: { "content-type": "application/json" } });
      },
      { limits: { ...LIMITS, maxResponseBytes: maximum } },
    );
    try {
      await expect(
        real.send(modernRequest("tools/call", "owner", { name: "effect" })),
      ).rejects.toThrow(expected);
      expect(calls).toBe(1);
    } finally {
      real.close();
    }
  }
});

it("modern HTTP captures endpoint version fetch signal authority and limits once", async () => {
  const abort = new AbortController();
  let current = true;
  let calls = 0;
  const limits = { ...LIMITS };
  const options = {
    protocolVersion: "2026-07-28" as StatelessHttpTransportOptions["protocolVersion"],
    endpoint: "http://127.0.0.1:43123/mcp",
    signal: abort.signal,
    isCurrentAuthority: () => current,
    limits,
    fetch: async (endpoint: string, init: RequestInit) => {
      calls++;
      expect(endpoint).toBe("http://127.0.0.1:43123/mcp");
      expect(new Headers(init.headers).get("mcp-protocol-version")).toBe("2026-07-28");
      if (typeof init.body !== "string") throw new Error("missing request body");
      const message = parseRpcEnvelope(encoder.encode(init.body));
      if (message.kind !== "request") throw new Error("expected request");
      return new Response(wireJson(encodeRpcResponse(message.id, { result: {} })), {
        headers: { "content-type": "application/json" },
      });
    },
  };
  const real = createStatelessHttpTransport(options);
  options.protocolVersion = "2025-11-25";
  options.endpoint = "http://127.0.0.2:43123/other";
  options.signal = new AbortController().signal;
  options.isCurrentAuthority = () => true;
  options.fetch = async () => {
    throw new Error("replacement fetch");
  };
  limits.maxQueuedFrames = 1;
  try {
    await real.send(modernRequest("tools/list", "captured"));
    await real.send(modernRequest("tools/list", "captured-again"));
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({ id: "captured" });
    current = false;
    expect(() => real.receive()).toThrow("authority is no longer current");
    await expect(real.send(modernRequest("tools/list", "revoked"))).rejects.toThrow("authority");
    expect(calls).toBe(2);
  } finally {
    real.close();
  }
});

it("modern HTTP fences abort close and revocation during fetch and stream delivery", async () => {
  for (const fence of ["abort", "close", "revoke"] as const) {
    const abort = new AbortController();
    let current = true;
    let calls = 0;
    const response = deferred<Response>();
    let requestSignal: AbortSignal | null | undefined;
    const overrides = { signal: abort.signal, isCurrentAuthority: () => current };
    const real = modernTransport(async (_endpoint, init) => {
      calls++;
      requestSignal = init.signal;
      return response.promise;
    }, overrides);
    overrides.signal = new AbortController().signal;
    overrides.isCurrentAuthority = () => true;
    const pending = real.send(modernRequest("tools/call", "owner", { name: "effect" }));
    if (fence === "abort") abort.abort(new Error("owner aborted"));
    else if (fence === "close") real.close();
    else current = false;
    response.resolve(
      new Response(wireJson(encodeRpcResponse("owner", { result: {} })), {
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(pending).rejects.toThrow(/aborted|closed|authority/);
    expect(requestSignal?.aborted).toBe(true);
    await expect(real.send(modernRequest("tools/list", "late"))).rejects.toThrow(
      /aborted|closed|authority/,
    );
    expect(() => real.receive()).toThrow(/aborted|closed|authority/);
    expect(calls).toBe(1);
    real.close();
  }

  for (const fence of ["abort", "close", "revoke"] as const) {
    const abort = new AbortController();
    const cancelled = deferred<void>();
    let current = true;
    let calls = 0;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const real = modernTransport(
      async () => {
        calls++;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(value) {
              controller = value;
            },
            cancel() {
              cancelled.resolve();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
      { signal: abort.signal, isCurrentAuthority: () => current },
    );
    await real.send(modernRequest("tools/list", "stream"));
    await expect(
      real.send(
        encodeRpcNotification("notifications/cancelled", {
          requestId: "stream",
        }),
      ),
    ).rejects.toThrow("not legacy initialization or control");
    controller.enqueue(
      encoder.encode(
        sse(
          encodeRpcNotification("notifications/message", {
            data: "stream still usable after unsupported cancellation",
          }),
        ),
      ),
    );
    expect(parseRpcEnvelope(await real.receive())).toMatchObject({ kind: "notification" });
    const receive = real.receive();
    if (fence === "abort") abort.abort(new Error("stream aborted"));
    else if (fence === "close") real.close();
    else {
      current = false;
      controller.enqueue(encoder.encode(sse(encodeRpcResponse("stream", { result: {} }))));
    }
    await expect(receive).rejects.toThrow(/aborted|closed|authority/);
    await cancelled.promise;
    expect(() =>
      controller.enqueue(encoder.encode(sse(encodeRpcResponse("stream", { result: {} })))),
    ).toThrow(/closed/i);
    expect(calls).toBe(1);
    real.close();
  }
});

it("modern HTTP preserves endpoint and response-era restrictions without fallback", async () => {
  let calls = 0;
  const fetch: StatelessHttpTransportOptions["fetch"] = async () => {
    calls++;
    throw new Error("endpoint refusal must precede fetch");
  };
  for (const endpoint of [
    "http://localhost/mcp",
    "http://2130706433/mcp",
    "http://127.1/mcp",
    "http://user@127.0.0.1/mcp",
    "http://192.0.2.1/mcp",
    "http://127.0.0.1/mcp?key=value",
  ]) {
    expect(() => modernTransport(fetch, { endpoint })).toThrow(/loopback|userinfo|query/u);
  }
  expect(() =>
    modernTransport(fetch, {
      protocolVersion: undefined,
    } as unknown as Partial<StatelessHttpTransportOptions>),
  ).toThrow("explicit supported protocol selection");
  expect(calls).toBe(0);
  for (const headers of [
    { "mcp-session-id": "legacy-session" },
    { "mcp-protocol-version": "2025-11-25" },
  ]) {
    const real = modernTransport(async () => {
      calls++;
      return new Response("{}", { headers: { ...headers, "content-type": "application/json" } });
    });
    await expect(real.send(modernRequest("tools/list", "owner"))).rejects.toThrow(
      /session ID|different protocol/,
    );
    real.close();
  }
  const redirect = modernTransport(async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: "http://192.0.2.1/mcp" } });
  });
  await expect(redirect.send(modernRequest("tools/list", "owner"))).rejects.toThrow(/200 response/);
  redirect.close();
  expect(calls).toBe(3);
});

it("modern HTTP bounds queued frames received bytes pending receives and active requests", async () => {
  for (const [limits, expected] of [
    [{ ...LIMITS, maxQueuedFrames: 1 }, /queued-frame budget/],
    [{ ...LIMITS, maxQueuedBytes: 1 }, /queued-frame budget/],
    [{ ...LIMITS, maxReceivedFrames: 1 }, /received-frame budget/],
    [{ ...LIMITS, maxReceivedBytes: 1 }, /received-frame budget/],
  ] as const) {
    let cancelled = 0;
    const cancellation = deferred<void>();
    const real = modernTransport(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  sse(
                    encodeRpcNotification("notifications/resources/updated", { uri: "bounded" }),
                  ) + sse(encodeRpcResponse("owner", { result: {} })),
                ),
              );
            },
            cancel() {
              cancelled++;
              cancellation.resolve();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
      { limits },
    );
    try {
      await real.send(modernRequest("tools/list", "owner"));
      await cancellation.promise;
      await expect(async () => real.receive()).rejects.toThrow(expected);
      expect(cancelled).toBe(1);
    } finally {
      real.close();
    }
  }

  // An oversized reply fails only its own call, not the connection.
  for (const limits of [
    { ...LIMITS, maxSseLineBytes: 8 },
    { ...LIMITS, maxSseEventBytes: 8 },
  ]) {
    const oversized = modernTransport(
      async () =>
        new Response(sse(encodeRpcResponse("owner", { result: {} })), {
          headers: { "content-type": "text/event-stream" },
        }),
      { limits },
    );
    try {
      await oversized.send(modernRequest("tools/list", "owner"));
      expect(parseRpcEnvelope(await oversized.receive())).toMatchObject({ id: "owner", error: {} });
    } finally {
      oversized.close();
    }
  }

  let calls = 0;
  let cancelled = 0;
  const active = modernTransport(
    async () => {
      calls++;
      return new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled++;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
    { limits: { ...LIMITS, maxActiveRequests: 1 } },
  );
  await active.send(modernRequest("tools/list", "first"));
  await expect(active.send(modernRequest("tools/list", "second"))).rejects.toThrow(
    /active request/,
  );
  expect(calls).toBe(1);
  expect(cancelled).toBe(1);
  active.close();

  const waiting = modernTransport(
    async () => {
      throw new Error("no POST expected");
    },
    {
      limits: { ...LIMITS, maxActiveRequests: 1 },
    },
  );
  const pending = waiting.receive();
  expect(() => waiting.receive()).toThrow("pending receive limit");
  await expect(pending).rejects.toThrow("pending receive limit");
  waiting.close();
});

it("legacy HTTP permits concurrent pending receives beyond the active POST limit", async () => {
  const real = transport(
    async (_input, init) => {
      const message = request(init);
      if (message.kind !== "request") throw new Error("expected request");
      return new Response(
        sse(encodeRpcNotification("notifications/message", { data: "permitted" })) +
          sse(encodeRpcResponse(message.id, { result: {} })),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
    new AbortController().signal,
    () => true,
    { ...LIMITS, maxActiveRequests: 1 },
  );
  try {
    const notification = real.receive();
    const response = real.receive();
    await real.send(encodeRpcRequest("tools/list", "legacy"));
    expect(parseRpcEnvelope(await notification)).toMatchObject({
      kind: "notification",
      method: "notifications/message",
      params: { data: "permitted" },
    });
    expect(parseRpcEnvelope(await response)).toMatchObject({
      kind: "response",
      id: "legacy",
      result: {},
    });
  } finally {
    real.close();
  }
});
