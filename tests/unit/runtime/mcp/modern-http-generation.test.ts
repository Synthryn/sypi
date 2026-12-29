import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
  type RpcId,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import {
  prepareModernHttpGeneration,
  type ModernHttpGenerationOptions,
} from "../../../../packages/runtime/src/mcp/modern-http-generation.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const encoder = new TextEncoder();
const discovery: ControlObject = {
  resultType: "complete",
  supportedVersions: ["2026-07-28"],
  capabilities: { tools: {} },
  _meta: { "io.modelcontextprotocol/serverInfo": { name: "local-server", version: "1" } },
};
const good: ControlObject = {
  name: "lookup",
  inputSchema: {
    type: "object",
    properties: {
      nested: {
        type: "object",
        properties: { region: { type: "string", "x-mcp-header": "Region" } },
      },
      optional: { type: ["string", "null"], default: null },
    },
  },
};

type TestFetch = (input: string, init: RequestInit) => Promise<Response>;

function options(
  fetch: TestFetch,
  signal = new AbortController().signal,
  isCurrentAuthority = () => true,
): ModernHttpGenerationOptions {
  return {
    protocolVersion: "2026-07-28",
    endpoint: "http://127.0.0.1:43123/mcp",
    fetch,
    signal,
    isCurrentAuthority,
    clientInfo: { name: "SyPi", version: "test" },
    limits: {
      maxResponseBytes: 1_000_000,
      maxSseEventBytes: 1_000_000,
      maxSseLineBytes: 500_000,
      maxQueuedFrames: 16,
      maxQueuedBytes: 2_000_000,
      maxReceivedFrames: 128,
      maxReceivedBytes: 2_000_000,
      maxActiveRequests: 8,
      maxLifetimeMs: 1_000,
    },
  };
}

function response(id: RpcId, result: ControlValue): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    headers: { "content-type": "application/json" },
  });
}

function message(init: RequestInit) {
  if (typeof init.body !== "string") throw new Error("expected JSON request");
  const request = parseRpcEnvelope(encoder.encode(init.body));
  if (request.kind !== "request")
    throw new Error("expected request, not initialization notification or callback");
  expect(init.method).toBe("POST");
  expect(init.redirect).toBe("error");
  expect(init.credentials).toBe("omit");
  expect(request.params).toMatchObject({
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  });
  return request;
}

function listed(tools: readonly ControlValue[], nextCursor?: string): ControlObject {
  return { resultType: "complete", tools, ...(nextCursor === undefined ? {} : { nextCursor }) };
}

// The transport's 1 s lifetime is a real deadline that a loaded machine can outlast.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

it("captures discovery and paginated schemas, excludes only invalid headers, and projects factory headers", async () => {
  const calls: string[] = [];
  const ids = new Set<RpcId>();
  const listParams: unknown[] = [];
  let toolPages = 0;
  const fetch: TestFetch = async (endpoint, init) => {
    expect(endpoint).toBe("http://127.0.0.1:43123/mcp");
    const request = message(init);
    expect(ids.has(request.id)).toBe(false);
    ids.add(request.id);
    calls.push(request.method);
    expect(request.params).toMatchObject({
      _meta: { "io.modelcontextprotocol/clientInfo": { name: "SyPi", version: "test" } },
    });
    if (request.method === "server/discover") return response(request.id, discovery);
    if (request.method === "tools/list") {
      toolPages++;
      listParams.push(request.params);
      if (toolPages === 1)
        return response(
          request.id,
          listed(
            [
              {
                name: "invalid",
                inputSchema: {
                  type: "object",
                  properties: { value: { type: "number", "x-mcp-header": "Value" } },
                },
              },
              {
                name: "unreachable",
                inputSchema: {
                  type: "object",
                  $ref: "#/$defs/record",
                  properties: { value: { type: "string", "x-mcp-header": "Value" } },
                },
              },
            ],
            "page-two",
          ),
        );
      return response(request.id, listed([good]));
    }
    expect(request.method).toBe("tools/call");
    expect(new Headers(init.headers).get("mcp-param-region")).toBe("west");
    return response(request.id, { resultType: "complete", content: [] });
  };
  const selected = options(fetch);
  const pending = prepareModernHttpGeneration(selected);
  Reflect.set(selected.clientInfo, "name", "changed");
  Reflect.set(selected, "endpoint", "http://127.0.0.1:9999/other");
  const generation = await pending;
  expect(calls).toEqual(["server/discover", "tools/list", "tools/list"]);
  expect(listParams[1]).toMatchObject({ cursor: "page-two" });
  expect(generation.toolsSupported).toBe(true);
  expect(generation.tools.map((tool) => tool["name"])).toEqual(["lookup"]);
  expect(generation.excludedTools).toEqual(["invalid", "unreachable"]);
  expect(generation.serverInfo).toEqual({ name: "local-server", version: "1" });
  expect(Object.isFrozen(generation)).toBe(true);
  expect(Object.isFrozen(generation.tools)).toBe(true);
  expect(Object.isFrozen(generation.modernToolSchemas["lookup"])).toBe(true);
  expect(Reflect.set(generation.modernToolSchemas, "lookup", {})).toBe(false);
  const schema = generation.modernToolSchemas["lookup"] as ControlObject;
  const properties = schema["properties"] as ControlObject;
  expect(Object.isFrozen(properties["nested"])).toBe(true);
  expect((properties["optional"] as ControlObject)["default"]).toBeNull();
  const transport = generation.createTransport();
  try {
    await transport.send(
      encodeRpcRequest("tools/call", "call-one", {
        name: "lookup",
        arguments: { nested: { region: "west" } },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "SyPi", version: "test" },
        },
      }),
    );
    expect(parseRpcEnvelope(await transport.receive())).toMatchObject({
      id: "call-one",
      result: { resultType: "complete" },
    });
  } finally {
    transport.close();
  }
});

it("keeps literal annotation keys in schema data without projecting them as headers", async () => {
  const literal = { "x-mcp-header": "business-value" };
  const schema: ControlObject = {
    type: "object",
    properties: {
      payload: {
        type: "object",
        default: literal,
        examples: [literal],
        enum: [literal],
        const: literal,
      },
      "x-mcp-header": { type: "string" },
    },
    $defs: { "x-mcp-header": { type: "string" } },
  };
  const generation = await prepareModernHttpGeneration(
    options(async (_endpoint, init) => {
      const request = message(init);
      if (request.method === "server/discover") return response(request.id, discovery);
      if (request.method === "tools/list")
        return response(request.id, listed([{ name: "literal", inputSchema: schema }]));
      expect(new Headers(init.headers).has("mcp-param-business-value")).toBe(false);
      return response(request.id, { resultType: "complete", content: [] });
    }),
  );
  expect(generation.excludedTools).toEqual([]);
  expect(generation.tools.map((tool) => tool["name"])).toEqual(["literal"]);
  expect(generation.modernToolSchemas["literal"]).toEqual(schema);
  const transport = generation.createTransport();
  try {
    await transport.send(
      encodeRpcRequest("tools/call", "literal-call", {
        name: "literal",
        arguments: { payload: literal },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }),
    );
    expect(parseRpcEnvelope(await transport.receive())).toMatchObject({
      id: "literal-call",
      result: { resultType: "complete" },
    });
  } finally {
    transport.close();
  }
});

it("still excludes header annotations in unreachable schema-valued keywords", async () => {
  const annotation = { type: "string", "x-mcp-header": "Value" };
  const schemas: ControlObject = {
    $defs: { value: annotation },
    definitions: { value: annotation },
    patternProperties: { value: annotation },
    dependentSchemas: { value: annotation },
    dependencies: { value: annotation },
    items: annotation,
    prefixItems: [annotation],
    contains: annotation,
    additionalItems: annotation,
    additionalProperties: annotation,
    unevaluatedItems: annotation,
    unevaluatedProperties: annotation,
    propertyNames: annotation,
    oneOf: [annotation],
    anyOf: [annotation],
    allOf: [annotation],
    not: annotation,
    if: annotation,
    // oxlint-disable-next-line unicorn/no-thenable -- JSON Schema keyword, not a promise.
    then: annotation,
    else: annotation,
    contentSchema: annotation,
  };
  const generation = await prepareModernHttpGeneration(
    options(async (_endpoint, init) => {
      const request = message(init);
      return response(
        request.id,
        request.method === "server/discover"
          ? discovery
          : listed([
              ...Object.entries(schemas).map(([name, child], index) => ({
                name: "invalid-" + String(index),
                inputSchema: { type: "object", [name]: child },
              })),
              good,
            ]),
      );
    }),
  );
  expect(generation.excludedTools).toEqual(
    Object.keys(schemas).map((_name, index) => "invalid-" + String(index)),
  );
  expect(generation.tools.map((tool) => tool["name"])).toEqual(["lookup"]);
});

it("returns honest unsupported empty tools without probing when discovery lacks tools", async () => {
  const calls: string[] = [];
  const generation = await prepareModernHttpGeneration(
    options(async (_endpoint, init) => {
      const request = message(init);
      calls.push(request.method);
      return response(request.id, {
        resultType: "complete",
        supportedVersions: ["2026-07-28"],
        capabilities: {},
      });
    }),
  );
  expect(calls).toEqual(["server/discover"]);
  expect(generation.toolsSupported).toBe(false);
  expect(generation.tools).toEqual([]);
  expect(generation.serverInfo).toBeUndefined();
});

it("refuses malformed discovery and incomplete metadata with a permitted completed control", async () => {
  for (const invalid of [
    { ...discovery, supportedVersions: ["2025-11-25"] },
    { ...discovery, capabilities: { tools: true } },
    { ...discovery, capabilities: { tools: { listChanged: "yes" } } },
    { ...discovery, _meta: null },
    { ...discovery, _meta: { "io.modelcontextprotocol/serverInfo": { name: "missing-version" } } },
    { ...discovery, resultType: "input_required" },
  ]) {
    let calls = 0;
    await expect(
      prepareModernHttpGeneration(
        options(async (_endpoint, init) => {
          calls++;
          return response(message(init).id, invalid);
        }),
      ),
    ).rejects.toThrow(/version|capabilit|metadata|serverInfo|completed/u);
    expect(calls).toBe(1);
  }
  const control = await prepareModernHttpGeneration(
    options(async (_endpoint, init) => {
      const request = message(init);
      return response(
        request.id,
        request.method === "server/discover" ? discovery : listed([good]),
      );
    }),
  );
  expect(control.tools).toHaveLength(1);
});

it("refuses duplicate names, cursor loops, malformed descriptors and finite listing overflow", async () => {
  const scenarios: readonly (readonly ControlObject[])[] = [
    [listed([good, good])],
    [listed([good], "same"), listed([], "same")],
    [listed([{ name: "bad", inputSchema: null }])],
    [listed([{ name: "bad", inputSchema: { type: "array" } }])],
    [{ resultType: "complete", tools: {} }],
    [{ ...listed([]), nextCursor: null }],
    [{ ...listed([]), _meta: [] }],
    [
      listed(
        Array.from({ length: 501 }, (_, index) => ({
          name: "tool" + String(index),
          inputSchema: { type: "object" },
        })),
      ),
    ],
    Array.from({ length: 32 }, (_, index) => listed([], "page" + String(index))),
  ];
  for (const pages of scenarios) {
    let page = 0;
    await expect(
      prepareModernHttpGeneration(
        options(async (_endpoint, init) => {
          const request = message(init);
          const result = request.method === "server/discover" ? discovery : pages[page++];
          if (result === undefined) throw new Error("unexpected extra page");
          return response(request.id, result);
        }),
      ),
    ).rejects.toThrow(/duplicate|cursor|descriptor|tools|limit|metadata/u);
    expect(page).toBeLessThanOrEqual(32);
  }
});

it("closes the bootstrap SSE stream after completed discovery and fences revoked or aborted factories", async () => {
  for (const action of ["control", "revoke", "abort"] as const) {
    let cancelled = 0;
    let current = true;
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const abort = new AbortController();
    const generation = await prepareModernHttpGeneration(
      options(
        async (_endpoint, init) => {
          const request = message(init);
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
                controller.enqueue(
                  encoder.encode(
                    "data: " +
                      JSON.stringify({
                        jsonrpc: "2.0",
                        id: request.id,
                        result: {
                          resultType: "complete",
                          supportedVersions: ["2026-07-28"],
                          capabilities: {},
                        },
                      }) +
                      "\n\n",
                  ),
                );
              },
              cancel() {
                cancelled++;
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
        abort.signal,
        () => current,
      ),
    );
    expect(cancelled).toBe(1);
    expect(() => stream.enqueue(encoder.encode("late"))).toThrow(/closed/iu);
    if (action === "revoke") current = false;
    if (action === "abort") abort.abort(new Error("generation abort"));
    let factoryError: unknown;
    try {
      generation.createTransport().close();
    } catch (error) {
      factoryError = error;
    }
    const refusal = expect.objectContaining({ message: expect.stringMatching(/authority|abort/u) });
    expect(factoryError).toEqual(action === "control" ? undefined : refusal);
  }
});

it("fences late discovery after revocation or abort without listing or exposing a generation", async () => {
  for (const action of ["control", "revoke", "abort"] as const) {
    const { promise: started, resolve: entered } = deferred<void>();
    const { promise: late, resolve: release } = deferred<Response>();
    let requestId: RpcId = 0;
    let current = true;
    let calls = 0;
    let cancelled = 0;
    const { promise: disposal, resolve: disposed } = deferred<void>();
    const abort = new AbortController();
    const pending = prepareModernHttpGeneration(
      options(
        async (_endpoint, init) => {
          calls++;
          requestId = message(init).id;
          entered();
          return late;
        },
        abort.signal,
        () => current,
      ),
    );
    const outcome = pending.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await started;
    if (action === "revoke") current = false;
    if (action === "abort") abort.abort(new Error("late abort"));
    release(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: requestId,
                  result: {
                    resultType: "complete",
                    supportedVersions: ["2026-07-28"],
                    capabilities: {},
                  },
                }),
              ),
            );
            if (action === "control") controller.close();
          },
          cancel() {
            cancelled++;
            disposed();
          },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );
    const result = await outcome;
    expect(calls).toBe(1);
    if (action !== "control") await disposal;
    expect("value" in result).toBe(action === "control");
    expect("error" in result).toBe(action !== "control");
    expect(cancelled).toBe(action === "control" ? 0 : 1);
  }
});

it("ignores request-related SSE notifications before discovery and tool-list completed responses", async () => {
  const calls: string[] = [];
  const generation = await prepareModernHttpGeneration(
    options(async (_endpoint, init) => {
      const request = message(init);
      calls.push(request.method);
      const result = request.method === "server/discover" ? discovery : listed([good]);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                "data: " +
                  JSON.stringify({
                    jsonrpc: "2.0",
                    method: "notifications/progress",
                    params: { progressToken: "metadata", progress: 1 },
                  }) +
                  "\n\n",
              ),
            );
            controller.enqueue(
              encoder.encode(
                "data: " + JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n\n",
              ),
            );
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }),
  );
  expect(calls).toEqual(["server/discover", "tools/list"]);
  expect(generation.toolsSupported).toBe(true);
  expect(generation.tools.map((tool) => tool["name"])).toEqual(["lookup"]);
  expect(generation.serverInfo).toEqual({ name: "local-server", version: "1" });
});
