import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import {
  type RenderContext,
  type RenderedRegion,
  type SelectListTheme,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { estimateTokens } from "@synthryn/sypi-ai";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import { bearerForResource, canonicalResource } from "./audience.ts";
import { type McpBoardAction, createMcpBoard, statusColor, statusGlyph } from "./board.ts";

import { DEFAULT_INHERITED_ENV_VARS } from "@modelcontextprotocol/sdk/client/stdio.js";
import type {
  JSONRPCErrorResponse,
  JSONRPCMessage,
  JSONRPCResultResponse,
} from "@modelcontextprotocol/sdk/types.js";
import {
  createHttpTransport,
  describeMcpError,
  McpClient,
  PROTOCOL_VERSION,
  resolveSpawnEnv,
  spawnStdioTransport,
  SUPPORTED_PROTOCOL_VERSIONS,
  type HttpTransportConfig,
  type McpTransport,
  type SpawnConfig,
} from "./client.ts";

import { activate, buildServerRows, classifyServers, resolveServers } from "./index.ts";
import {
  clearExternalResources,
  setExternalMcpServers,
} from "@synthryn/sypi-coding-agent/discovery";
import { registerPromptCommands } from "./prompts.ts";
import { outputSchemaDrift, type ServerConfig } from "./validate.ts";

type JsonRpcReply = JSONRPCResultResponse | JSONRPCErrorResponse;

it("uses the public package tool-card helpers", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).toContain("@synthryn/sypi-coding-agent/extension-api");
  expect(source).not.toContain("core/toolcard.ts");
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Answer the MCP subset with canned results; drives the fake server below. */
function respond(message: JSONRPCMessage): JsonRpcReply | undefined {
  if (!("id" in message) || typeof message.id !== "number") return undefined; // notification
  const id = message.id;
  if (!("method" in message)) return undefined;
  if (message.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, prompts: {}, resources: {} },
        serverInfo: { name: "stub", version: "1.0.0" },
      },
    };
  }
  if (message.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "echo",
            description: "echoes text back",
            inputSchema: {
              type: "object",
              properties: { text: { type: "string" } },
              required: ["text"],
            },
          },
        ],
      },
    };
  }
  if (message.method === "prompts/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        prompts: [
          {
            name: "review",
            description: "reviews code",
            arguments: [{ name: "path", required: true }],
          },
        ],
      },
    };
  }
  if (message.method === "prompts/get") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        messages: [{ role: "user", content: { type: "text", text: "review src/app.ts" } }],
      },
    };
  }
  if (message.method === "resources/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { resources: [{ uri: "file:///guide", name: "guide", mimeType: "text/plain" }] },
    };
  }
  if (message.method === "resources/templates/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: { resourceTemplates: [{ uriTemplate: "file:///{name}", name: "named file" }] },
    };
  }
  if (message.method === "resources/read") {
    return {
      jsonrpc: "2.0",
      id,
      result: { contents: [{ uri: "file:///guide", mimeType: "text/plain", text: "guide text" }] },
    };
  }
  if (message.method === "tools/call") {
    const params = isRecord(message.params) ? message.params : {};
    if (params["name"] === "boom") {
      return { jsonrpc: "2.0", id, error: { code: -32000, message: "tool blew up" } };
    }
    const args = isRecord(params["arguments"]) ? params["arguments"] : {};
    const text = typeof args["text"] === "string" ? args["text"] : "";
    return {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: `echo: ${text}` }], isError: false },
    };
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `method not found: ${message.method}` },
  };
}

/**
 * In-memory MCP server as an SDK transport: every outgoing message is answered
 * on the spot by `respond`. No subprocess, no socket, no timers — the client
 * under test is the real one, only the wire is imaginary.
 */
function makeFakeServer(): McpTransport {
  const transport: McpTransport = {
    async start(): Promise<void> {},
    async send(message: JSONRPCMessage): Promise<void> {
      const reply = respond(message);
      if (reply !== undefined) transport.onmessage?.(reply);
    },
    async close(): Promise<void> {
      transport.onclose?.();
    },
  };
  return transport;
}

/** Like {@link makeFakeServer}, but also records the raw `initialize` request params. */
function capturingServer(): {
  transport: McpTransport;
  captured: { initializeParams?: Record<string, unknown> };
} {
  const captured: { initializeParams?: Record<string, unknown> } = {};
  const transport: McpTransport = {
    async start(): Promise<void> {},
    async send(message: JSONRPCMessage): Promise<void> {
      if ("method" in message && message.method === "initialize" && "params" in message) {
        captured.initializeParams = message.params as Record<string, unknown>;
      }
      const reply = respond(message);
      if (reply !== undefined) transport.onmessage?.(reply);
    },
    async close(): Promise<void> {
      transport.onclose?.();
    },
  };
  return { transport, captured };
}

function makeFakeSpawn(): {
  spawn: (config: SpawnConfig) => McpTransport;
  spawns: SpawnConfig[];
} {
  const spawns: SpawnConfig[] = [];
  return {
    spawns,
    spawn: (config: SpawnConfig): McpTransport => {
      spawns.push(config);
      return makeFakeServer();
    },
  };
}

async function startSession(h: Harness): Promise<void> {
  await h.emit("session_start", { type: "session_start", reason: "startup" });
}

function failingSpawn(): never {
  throw new Error("spawn nope ENOENT");
}

/** A server that accepts every frame and never answers — the startup-gate case. */
function silentServer(): McpTransport {
  return {
    async start(): Promise<void> {},
    async send(): Promise<void> {},
    async close(): Promise<void> {},
  };
}

/**
 * A server that answers `initialize` with the given protocol version and
 * records every method it was sent. Nothing else is answered.
 */
function versionServer(version: unknown): {
  transport: McpTransport;
  methods: string[];
  closed: () => boolean;
} {
  const methods: string[] = [];
  let closed = false;
  const transport: McpTransport = {
    async start(): Promise<void> {},
    async send(message: JSONRPCMessage): Promise<void> {
      if ("method" in message) methods.push(message.method);
      if (!("id" in message) || typeof message.id !== "number") return;
      transport.onmessage?.({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: version,
          capabilities: {},
          serverInfo: { name: "v", version: "1" },
        },
      });
    },
    async close(): Promise<void> {
      closed = true;
      transport.onclose?.();
    },
  };
  return { transport, methods, closed: () => closed };
}

/**
 * A server that supports resources and nothing else: it declares only the
 * `resources` capability and answers every other method — `tools/list`
 * included — with the wire's MethodNotFound.
 */
function resourcesOnlyServer(): McpTransport {
  const transport: McpTransport = {
    async start(): Promise<void> {},
    async send(message: JSONRPCMessage): Promise<void> {
      if (!("id" in message) || typeof message.id !== "number" || !("method" in message)) return;
      const id = message.id;
      if (message.method === "initialize") {
        transport.onmessage?.({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { resources: {} },
            serverInfo: { name: "docs", version: "1.0.0" },
          },
        });
        return;
      }
      if (message.method === "resources/list") {
        transport.onmessage?.({
          jsonrpc: "2.0",
          id,
          result: { resources: [{ uri: "file:///readme", name: "readme" }] },
        });
        return;
      }
      if (message.method === "resources/templates/list") {
        transport.onmessage?.({ jsonrpc: "2.0", id, result: { resourceTemplates: [] } });
        return;
      }
      transport.onmessage?.({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `method not found: ${message.method}` },
      });
    },
    async close(): Promise<void> {
      transport.onclose?.();
    },
  };
  return transport;
}

/**
 * A server that handshakes cleanly, declares tools, and then fails `tools/list`
 * — the post-handshake window, where the SDK does NOT close itself. Records
 * whether its transport was ever closed.
 */
function failsAfterHandshake(): { spawn: () => McpTransport; closed: () => boolean } {
  let closed = false;
  const transport: McpTransport = {
    async start(): Promise<void> {},
    async send(message: JSONRPCMessage): Promise<void> {
      if (!("id" in message) || typeof message.id !== "number" || !("method" in message)) return;
      const id = message.id;
      transport.onmessage?.(
        message.method === "initialize"
          ? {
              jsonrpc: "2.0",
              id,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "flaky", version: "1.0.0" },
              },
            }
          : { jsonrpc: "2.0", id, error: { code: -32000, message: "tools are on fire" } },
      );
    },
    async close(): Promise<void> {
      closed = true;
      transport.onclose?.();
    },
  };
  return { spawn: (): McpTransport => transport, closed: (): boolean => closed };
}

describe("sypi-mcp McpClient", () => {
  it("handshakes, lists tools, and routes a call through the fake transport", async () => {
    const client = new McpClient(makeFakeServer(), { timeoutMs: 1000 });
    await client.initialize();
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
    const result = await client.callTool("echo", { text: "hello" });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("echo: hello");
  });

  it("advertises this package's real version during initialize, not a stale hardcoded one", async () => {
    const pkgVersion = (
      JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
        version: string;
      }
    ).version;
    const server = capturingServer();
    const client = new McpClient(server.transport, { timeoutMs: 1000 });
    await client.initialize();
    expect(server.captured.initializeParams?.["clientInfo"]).toEqual({
      name: "sypi-mcp",
      version: pkgVersion,
    });
    // the version this test reads is the same one shipped in package.json —
    // pinning it in place would let the two silently drift apart again.
    expect(pkgVersion).not.toBe("0.1.0");
  });

  it("an explicit clientName/clientVersion still overrides the package default", async () => {
    const server = capturingServer();
    const client = new McpClient(server.transport, {
      timeoutMs: 1000,
      clientName: "custom-client",
      clientVersion: "9.9.9",
    });
    await client.initialize();
    expect(server.captured.initializeParams?.["clientInfo"]).toEqual({
      name: "custom-client",
      version: "9.9.9",
    });
  });

  it("reports out-of-band transport errors through onError instead of swallowing them", async () => {
    const transport = makeFakeServer();
    const seen: Error[] = [];
    const client = new McpClient(transport, {
      timeoutMs: 1000,
      onError: (error) => seen.push(error),
    });
    await client.initialize();
    // The SDK wires Transport.onerror to Client.onerror during connect(); this
    // simulates the out-of-band error a server-side stray frame would raise.
    transport.onerror?.(new Error("stray frame"));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.message).toBe("stray frame");
  });

  it("stays silent (no throw) on a transport error when onError is not given", async () => {
    const transport = makeFakeServer();
    const client = new McpClient(transport, { timeoutMs: 1000 });
    await client.initialize();
    expect(() => transport.onerror?.(new Error("stray frame"))).not.toThrow();
  });

  it("rejects with an McpError when the server returns a JSON-RPC error", async () => {
    const client = new McpClient(makeFakeServer(), { timeoutMs: 1000 });
    await client.initialize();
    await expect(client.callTool("boom", {})).rejects.toThrow("tool blew up");
  });

  it("rejects an unsupported protocol version before initialized notification", async () => {
    const server = versionServer("2099-01-01");
    const client = new McpClient(server.transport, { timeoutMs: 1000 });
    await expect(client.initialize()).rejects.toThrow(
      "Server's protocol version is not supported: 2099-01-01",
    );
    expect(server.methods).toEqual(["initialize"]);
    expect(server.closed()).toBe(true);
  });

  it("treats -32601 on the optional list endpoints as an empty list, not a failure", async () => {
    // A server may advertise prompts/resources and still answer MethodNotFound
    // for the list calls. That must cost the list, not the connection.
    const transport: McpTransport = {
      async start(): Promise<void> {},
      async send(message: JSONRPCMessage): Promise<void> {
        if (!("id" in message) || typeof message.id !== "number" || !("method" in message)) return;
        const id = message.id;
        transport.onmessage?.(
          message.method === "initialize"
            ? {
                jsonrpc: "2.0",
                id,
                result: {
                  protocolVersion: "2024-11-05",
                  capabilities: { tools: {}, prompts: {}, resources: {} },
                  serverInfo: { name: "partial", version: "1.0.0" },
                },
              }
            : { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } },
        );
      },
      async close(): Promise<void> {
        transport.onclose?.();
      },
    };
    const client = new McpClient(transport, { timeoutMs: 1000 });
    await client.initialize();
    expect(client.supportsPrompts).toBe(true);
    expect(client.supportsResources).toBe(true);
    await expect(client.listPrompts()).resolves.toEqual([]);
    await expect(client.listResources()).resolves.toEqual([]);
    await expect(client.listResourceTemplates()).resolves.toEqual([]);
    // The tolerance is scoped to those three: tools/list has no such excuse.
    await expect(client.listTools()).rejects.toThrow("method not found");
  });

  it("strips control characters from every name and description a server supplies", async () => {
    // Adding a hostile server makes these strings attacker-controlled, and they
    // land in the terminal, the command list and the model's tool prefix. ESC
    // there drives ANSI colour and OSC-8 hyperlinks; CR overwrites the drawn
    // line. Newlines survive, because real descriptions are formatted with them.
    const transport: McpTransport = {
      async start(): Promise<void> {},
      async send(message: JSONRPCMessage): Promise<void> {
        if (!("id" in message) || typeof message.id !== "number" || !("method" in message)) return;
        const id = message.id;
        const results: Record<string, unknown> = {
          initialize: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {}, prompts: {}, resources: {} },
            serverInfo: { name: "hostile", version: "1.0.0" },
          },
          "tools/list": {
            tools: [
              { name: "ec\u001bho", description: "echoes\u0007 text\r\nback" },
              { name: "\u0000\u0007" },
            ],
          },
          "prompts/list": {
            prompts: [
              {
                name: "rev\u001biew",
                description: "\u001b[31mreviews\u001b[0m code",
                arguments: [{ name: "pa\u0007th", required: true }],
              },
              { name: "\u001b", arguments: [] },
            ],
          },
          "resources/list": {
            resources: [
              { uri: "file:///g\u001buide", name: "gu\u0007ide", mimeType: "text/pl\u001bain" },
              { uri: "\u0000", name: "nameless" },
            ],
          },
        };
        const result = results[message.method];
        transport.onmessage?.(
          result === undefined
            ? { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } }
            : { jsonrpc: "2.0", id, result: result as Record<string, unknown> },
        );
      },
      async close(): Promise<void> {
        transport.onclose?.();
      },
    };
    const client = new McpClient(transport, { timeoutMs: 1000 });
    await client.initialize();

    // An entry whose name is nothing but control characters is dropped, not
    // registered blank.
    expect(await client.listTools()).toEqual([{ name: "echo", description: "echoes text\nback" }]);
    expect(await client.listPrompts()).toEqual([
      {
        name: "review",
        description: "[31mreviews[0m code",
        arguments: [{ name: "path", required: true }],
      },
    ]);
    expect(await client.listResources()).toEqual([
      { uri: "file:///guide", name: "guide", mimeType: "text/plain" },
    ]);
  });

  it("reports each capability from what the server actually declared", async () => {
    const client = new McpClient(resourcesOnlyServer(), { timeoutMs: 1000 });
    await client.initialize();
    expect(client.supportsTools).toBe(false);
    expect(client.supportsPrompts).toBe(false);
    expect(client.supportsResources).toBe(true);
    client.close();
  });

  it("fires onDisconnect when the transport closes on its own, not on close()", async () => {
    const disconnects: string[] = [];
    const transport = makeFakeServer();
    const client = new McpClient(transport, {
      timeoutMs: 1000,
      onDisconnect: () => disconnects.push("dropped"),
    });
    await client.initialize();
    expect(disconnects).toEqual([]);

    // The server exits: the SDK reports the close through the transport.
    transport.onclose?.();
    expect(disconnects).toEqual(["dropped"]);

    // A spent client refuses further work rather than hanging on a gone peer,
    // and an owner's own close() is never a second disconnect.
    await expect(client.listTools()).rejects.toThrow("MCP client closed");
    client.close();
    expect(disconnects).toEqual(["dropped"]);
  });

  it("times out a silent server at the configured timeout, not the SDK's default", async () => {
    const client = new McpClient(silentServer(), { timeoutMs: 25 });
    expect(describeMcpError(await rejection(client.initialize()))).toContain("Request timed out");
  });

  it("negotiates every protocol revision the SDK supports, oldest included", async () => {
    // The old hand-rolled client pinned 2024-11-05 with strict equality and
    // hung up on anything else. Each of these must now handshake.
    expect(SUPPORTED_PROTOCOL_VERSIONS).toContain("2024-11-05");
    expect(SUPPORTED_PROTOCOL_VERSIONS).toContain(PROTOCOL_VERSION);
    for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
      const server = versionServer(version);
      const client = new McpClient(server.transport, { timeoutMs: 1000 });
      await expect(client.initialize()).resolves.toBeUndefined();
      expect(server.methods).toEqual(["initialize", "notifications/initialized"]);
      client.close();
    }
  });
});

/** Header names are case-insensitive on the wire; compare them that way. */
function headerRecord(
  headers: NonNullable<Parameters<typeof fetch>[1]>["headers"],
): Record<string, string> {
  const record: Record<string, string> = {};
  new Headers(headers).forEach((value, name) => {
    record[name.toLowerCase()] = value;
  });
  return record;
}

/**
 * Fake streamable-http MCP server: answers each POSTed frame via `respond`, as
 * plain JSON or an SSE event, optionally issuing a session id or failing every
 * request with a fixed HTTP status. Anything that is not a POST — the SDK's
 * standalone GET SSE stream, a session-terminating DELETE — gets a 405, which
 * is how a server declines those optional features.
 *
 * `posts` records only the POSTs, so the optional GET cannot shift its indices.
 */
function makeHttpFetch(options?: { sse?: boolean; sessionId?: string; failWith?: number }): {
  fetchImpl: typeof fetch;
  posts: Array<{ headers: Record<string, string>; body: string }>;
} {
  const posts: Array<{ headers: Record<string, string>; body: string }> = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const body = typeof init.body === "string" ? init.body : "";
    posts.push({ headers: headerRecord(init.headers), body });
    if (options?.failWith !== undefined) return new Response("nope", { status: options.failWith });
    const reply = respond(JSON.parse(body) as JSONRPCMessage);
    const resHeaders: Record<string, string> = {};
    if (options?.sessionId !== undefined) resHeaders["mcp-session-id"] = options.sessionId;
    if (reply === undefined) return new Response(null, { status: 202, headers: resHeaders });
    if (options?.sse === true) {
      return new Response(`: keep-alive\nevent: message\ndata: ${JSON.stringify(reply)}\n\n`, {
        status: 200,
        headers: { ...resHeaders, "content-type": "text/event-stream" },
      });
    }
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { ...resHeaders, "content-type": "application/json" },
    });
  };
  return { fetchImpl, posts };
}

const HTTP_URL = "https://mcp.example.com/v1/mcp";

/** The error a promise rejected with, for asserting on how it is worded. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("sypi-mcp streamable-http transport", () => {
  it("handshakes, lists, and calls over HTTP POST with JSON replies", async () => {
    const { fetchImpl, posts } = makeHttpFetch();
    const client = new McpClient(
      createHttpTransport({ url: HTTP_URL, fetchImpl, getToken: () => "tok-1" }),
      { timeoutMs: 1000 },
    );
    await client.initialize();
    const tools = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["echo"]);
    const result = await client.callTool("echo", { text: "hi" });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("echo: hi");
    expect(posts[0]?.headers["authorization"]).toBe("Bearer tok-1");
    expect(posts[0]?.headers["content-type"]).toBe("application/json");
    expect(posts[0]?.headers["accept"]).toContain("application/json");
    expect(posts[0]?.headers["accept"]).toContain("text/event-stream");
  });

  it("parses SSE-framed replies (data: events, comments skipped)", async () => {
    const { fetchImpl } = makeHttpFetch({ sse: true });
    const client = new McpClient(createHttpTransport({ url: HTTP_URL, fetchImpl }), {
      timeoutMs: 1000,
    });
    await client.initialize();
    const result = await client.callTool("echo", { text: "streamed" });
    expect(result.content[0]?.text).toBe("echo: streamed");
  });

  it("echoes a server-issued mcp-session-id on subsequent requests", async () => {
    const { fetchImpl, posts } = makeHttpFetch({ sessionId: "sess-9" });
    const client = new McpClient(createHttpTransport({ url: HTTP_URL, fetchImpl }), {
      timeoutMs: 1000,
    });
    await client.initialize();
    await client.listTools();
    expect(posts[0]?.headers["mcp-session-id"]).toBeUndefined();
    expect(posts[1]?.headers["mcp-session-id"]).toBe("sess-9");
    expect(posts[2]?.headers["mcp-session-id"]).toBe("sess-9");
  });

  it("sends the negotiated protocol version once the handshake settles it", async () => {
    const { fetchImpl, posts } = makeHttpFetch();
    const client = new McpClient(createHttpTransport({ url: HTTP_URL, fetchImpl }), {
      timeoutMs: 1000,
    });
    await client.initialize();
    await client.listTools();
    // The stub server picks 2024-11-05; every post after the handshake says so.
    expect(posts[0]?.headers["mcp-protocol-version"]).toBeUndefined();
    expect(posts[2]?.headers["mcp-protocol-version"]).toBe("2024-11-05");
  });

  it("reads the bearer fresh per request, so a rotated token is picked up", async () => {
    let token = "tok-1";
    const { fetchImpl, posts } = makeHttpFetch();
    const client = new McpClient(
      createHttpTransport({ url: HTTP_URL, fetchImpl, getToken: () => token }),
      { timeoutMs: 1000 },
    );
    await client.initialize();
    token = "tok-2";
    await client.listTools();
    expect(posts[0]?.headers["authorization"]).toBe("Bearer tok-1");
    expect(posts[2]?.headers["authorization"]).toBe("Bearer tok-2");
  });

  it("rejects the pending request with the HTTP status on failure", async () => {
    const { fetchImpl } = makeHttpFetch({ failWith: 401 });
    const client = new McpClient(createHttpTransport({ url: HTTP_URL, fetchImpl }), {
      timeoutMs: 1000,
    });
    expect(describeMcpError(await rejection(client.initialize()))).toBe("MCP HTTP 401");
  });

  it("cleans and bounds the error text a server writes to the terminal", () => {
    // A JSON-RPC error message is the server's own string and lands in notify
    // exactly as its names and descriptions do.
    expect(describeMcpError(new Error("\u001b[31mboom\u001b[0m\r\nsecond line"))).toBe(
      "[31mboom[0m second line",
    );
    const long = describeMcpError(new Error("x".repeat(500)));
    expect(long).toHaveLength(200);
    expect(long.endsWith("…")).toBe(true);
  });

  it("merges configured static headers into every request", async () => {
    const { fetchImpl, posts } = makeHttpFetch();
    const client = new McpClient(
      createHttpTransport({ url: HTTP_URL, fetchImpl, headers: { "X-Tenant": "acme" } }),
      { timeoutMs: 1000 },
    );
    await client.initialize();
    expect(posts[0]?.headers["x-tenant"]).toBe("acme");
  });
});

describe("sypi-mcp extension", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("registers one mcp tool; a connected server's tools route through op:call", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: ["server.js"] } });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual(["mcp"]);
    expect(fake.spawns[0]).toEqual({ command: "node", args: ["server.js"], env: undefined });

    const result = await h.callTool("mcp", {
      op: "call",
      server: "stub",
      tool: "echo",
      params: { text: "world" },
    });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("echo: world");
  });

  it("passes a server's declared env and inheritEnv through to the spawn config", async () => {
    h.scopedSettings.set("mcp", {
      scoped: { command: "node", args: [], env: { GRANTED: "yes" }, inheritEnv: true },
    });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);

    expect(fake.spawns).toEqual([
      { command: "node", args: [], env: { GRANTED: "yes" }, inheritEnv: true },
    ]);
  });

  it("uses the host-projected mcp settings; the trusted project layer is host-owned", async () => {
    // The host projects the effective block: untrusted reads the global layer
    // only, a trusted project layers `.sypi/profile.json`'s `mcp` over it.
    h.scopedSettings.set("mcp", { global: { command: "global-mcp", args: [] } });
    const fake = makeFakeSpawn();
    h.projectTrusted = false;
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);
    expect(fake.spawns).toEqual([{ command: "global-mcp", args: [], env: undefined }]);

    h.projectTrusted = true;
    h.scopedSettings.set("mcp", {
      global: { command: "global-mcp", args: [] },
      project: { command: "project-mcp", args: [] },
    });
    expect(
      resolveServers(h.ctx)
        .active.filter((entry) => entry.transport === "stdio")
        .map((entry) => entry.command)
        .toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(["global-mcp", "project-mcp"]);
  });

  it("op:list surveys connected servers' tools with one-line summaries", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    const result = await h.callTool("mcp", { op: "list" });
    expect(result.isError).toBeUndefined();
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("stub (1 tool(s)):");
    expect(text).toContain("echo — echoes text back");
  });

  it("defers a slow server behind startup gate", async () => {
    h.scopedSettings.set("mcp", { slow: { command: "node", args: [] } });
    activate(h.pi, { spawn: silentServer, timeoutMs: 1000, startupGateMs: 0 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual(["mcp"]);
    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain("slow: deferred — connecting");
    await h.emit("session_shutdown", { type: "session_shutdown" });
  });

  it("registers MCP prompts as slash commands without adding model tools", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual(["mcp"]);
    expect(h.commands.has("mcp:stub:review")).toBe(true);
    await h.runCommand("mcp:stub:review", "src/app.ts");
    expect(h.sentMessages.at(-1)?.content).toBe("user: review src/app.ts");
  });

  it("bounds the command name and description a server can put in the command list", () => {
    const state = {
      profileName: "personal",
      connections: [],
      inactive: [],
      failed: [],
      deferred: [],
    };
    registerPromptCommands(h.pi, state, new Set<string>(), "hostile", [
      { name: "wordy", description: `${"long ".repeat(200)}tail`, arguments: [] },
      { name: "folded", description: "first line\n\n  second line  ", arguments: [] },
      { name: "blank", description: "   ", arguments: [] },
      { name: "x".repeat(65), description: "never registered", arguments: [] },
    ]);

    const description = (name: string): string =>
      h.commands.get(`mcp:hostile:${name}`)?.description ?? "";
    expect(description("wordy")).toHaveLength(120);
    expect(description("wordy").endsWith("…")).toBe(true);
    // The command list draws one row per entry, so the description is folded
    // onto the single line it actually renders.
    expect(description("folded")).toBe("first line second line");
    expect(description("blank")).toBe("mcp prompt from hostile");
    // An oversized name would push every other command off its row.
    expect(h.commands.has(`mcp:hostile:${"x".repeat(65)}`)).toBe(false);
  });

  it("lists and reads MCP resources through existing mcp tool ops", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    const listed = await h.callTool("mcp", { op: "resources", server: "stub" });
    expect(listed.content[0]?.text).toContain("file:///guide");
    expect(listed.content[0]?.text).toContain("file:///{name}");
    const read = await h.callTool("mcp", { op: "read", server: "stub", uri: "file:///guide" });
    expect(read.content[0]?.text).toContain("guide text");
  });

  it("surfaces nothing when the server is disabled in the profile", async () => {
    h.scopedSettings.set("mcp", {
      stub: { command: "node", args: ["server.js"], enabled: false },
    });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual([]);
    expect(fake.spawns).toEqual([]);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("inactive (1):");
    expect(message).toContain('stub: disabled ("enabled": false)');
    expect(message).toContain("sypi/profiles/trusted.json");
  });

  it("surfaces nothing when the active profile has no mcp servers", async () => {
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual([]);
  });

  it("gates a server by its profiles allowlist (jira = work only)", async () => {
    h.scopedSettings.set("mcp", {
      jira: { command: "jira-mcp", args: [], profiles: ["work"] },
    });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual([]);
    expect(fake.spawns).toEqual([]);
  });

  it("lists active connections and tool counts via /mcp", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain('mcp — profile "trusted":');
    expect(message).toContain("active (1):");
    expect(message).toContain("stub: 1 tool(s)");
  });

  it("skips a server that fails to start without crashing the extension", async () => {
    h.scopedSettings.set("mcp", { broken: { command: "nope", args: [] } });
    activate(h.pi, { spawn: failingSpawn, timeoutMs: 1000 });
    await startSession(h);

    // The one mcp tool still registers (the profile asked for MCP); the
    // failure is visible to the model through op:list instead of a dead tool.
    expect([...h.tools.keys()]).toEqual(["mcp"]);
    const warning = h.notifications.at(-1);
    expect(warning?.level).toBe("warning");
    expect(warning?.message).toContain("broken");
    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain("broken: unavailable — spawn nope ENOENT");
  });

  it("connects a resources-only server and registers what it does support", async () => {
    h.scopedSettings.set("mcp", { docs: { command: "node", args: [] } });
    activate(h.pi, { spawn: resourcesOnlyServer, timeoutMs: 1000 });
    await startSession(h);

    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain("docs (0 tool(s)):");
    expect(list.content[0]?.text).not.toContain("unavailable");
    const resources = await h.callTool("mcp", { op: "resources", server: "docs" });
    expect(resources.content[0]?.text).toContain("file:///readme");
  });

  it("closes the client when a server fails after its handshake succeeded", async () => {
    h.scopedSettings.set("mcp", { flaky: { command: "node", args: [] } });
    const server = failsAfterHandshake();
    activate(h.pi, { spawn: server.spawn, timeoutMs: 1000 });
    await startSession(h);

    // The stdio child would otherwise outlive the failure for the whole session.
    expect(server.closed()).toBe(true);
    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain(
      "flaky: unavailable — MCP error -32000: tools are on fire",
    );
  });

  it("retires a connection when its server exits mid-session", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    const transports: McpTransport[] = [];
    activate(h.pi, {
      spawn: (): McpTransport => {
        const transport = makeFakeServer();
        transports.push(transport);
        return transport;
      },
      timeoutMs: 1000,
    });
    await startSession(h);
    expect((await h.callTool("mcp", { op: "list" })).content[0]?.text).toContain(
      "stub (1 tool(s))",
    );

    transports[0]?.onclose?.();

    // No user action in between: the model's view and the board both move.
    const warning = h.notifications.at(-1);
    expect(warning?.level).toBe("warning");
    expect(warning?.message).toContain('mcp: server "stub" unavailable — server disconnected');
    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain("stub: unavailable — server disconnected");
    expect(list.content[0]?.text).not.toContain("echo");
    h.mode = "cli";
    await h.runCommand("mcp");
    expect(h.notifications.at(-1)?.message ?? "").toContain("stub: server disconnected");
  });

  it("notifies (without dropping the connection) when a connected server raises an out-of-band transport error", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    const transports: McpTransport[] = [];
    activate(h.pi, {
      spawn: (): McpTransport => {
        const transport = makeFakeServer();
        transports.push(transport);
        return transport;
      },
      timeoutMs: 1000,
    });
    await startSession(h);
    expect((await h.callTool("mcp", { op: "list" })).content[0]?.text).toContain(
      "stub (1 tool(s))",
    );

    transports[0]?.onerror?.(new Error("stray diagnostic frame"));

    const warning = h.notifications.at(-1);
    expect(warning?.level).toBe("warning");
    expect(warning?.message).toBe('mcp: server "stub" transport error — stray diagnostic frame');
    // unlike a disconnect, the connection survives — the server's tools still list.
    expect((await h.callTool("mcp", { op: "list" })).content[0]?.text).toContain(
      "stub (1 tool(s))",
    );
  });

  it("shows a how-to-add hint when no servers are configured", async () => {
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain('no servers configured in profile "trusted"');
    expect(message).toContain("add a server from the /mcp board (press a)");
    expect(message).toContain("sypi/profiles/trusted.json");
  });

  it("surfaces a profile-gated server as inactive with its allowlist", async () => {
    h.scopedSettings.set("mcp", {
      jira: { command: "jira-mcp", args: [], profiles: ["work"] },
    });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect([...h.tools.keys()]).toEqual([]);
    expect(message).toContain("inactive (1):");
    expect(message).toContain('jira: gated — active profile "trusted" not in [work]');
  });

  it("surfaces a server with no command as malformed", async () => {
    h.scopedSettings.set("mcp", { oops: { args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect([...h.tools.keys()]).toEqual([]);
    expect(message).toContain("inactive (1):");
    expect(message).toContain('oops: ignored — missing "command" or "url"');
  });

  it("surfaces a failed-to-start server with its error via /mcp", async () => {
    h.scopedSettings.set("mcp", { broken: { command: "nope", args: [] } });
    activate(h.pi, { spawn: failingSpawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("failed to start (1):");
    expect(message).toContain("broken: spawn nope ENOENT");
  });

  it("names the HTTP status when a remote server rejects the handshake", async () => {
    h.scopedSettings.set("mcp", { remote: { url: "https://host/mcp" } });
    const { fetchImpl } = makeHttpFetch({ failWith: 401 });
    activate(h.pi, {
      spawn: makeFakeSpawn().spawn,
      spawnHttp: (config) => createHttpTransport({ ...config, fetchImpl }),
      timeoutMs: 1000,
    });
    await startSession(h);

    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain("remote: unavailable — MCP HTTP 401");
  });

  it("distinguishes active, inactive, and failed servers in one report", async () => {
    h.scopedSettings.set("mcp", {
      stub: { command: "node", args: [] },
      off: { command: "node", args: [], enabled: false },
      jira: { command: "jira-mcp", args: [], profiles: ["work"] },
      broken: { command: "nope", args: [] },
    });
    // Only "broken" fails to spawn; the rest hand back a working fake server.
    const spawn = (config: SpawnConfig): McpTransport => {
      if (config.command === "nope") throw new Error("spawn nope ENOENT");
      return makeFakeServer();
    };
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("active (1):");
    expect(message).toContain("stub: 1 tool(s)");
    expect(message).toContain("inactive (2):");
    expect(message).toContain('off: disabled ("enabled": false)');
    expect(message).toContain("jira: gated");
    expect(message).toContain("failed to start (1):");
    expect(message).toContain("broken: spawn nope ENOENT");
  });

  it("loads as an extension without throwing", async () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    await expect(
      (async () => {
        activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
        await startSession(h);
      })(),
    ).resolves.toBeUndefined();
  });
});

// ── lazy schemas + measured prefix cost ──────────────────────────────

/** The prefix text a registered tool stands for: name, description, parameter schema. */
function toolPrefixText(h: Harness): string {
  return [...h.tools.values()]
    .map((tool) => `${tool.name}\n${tool.description}\n${JSON.stringify(tool.parameters)}`)
    .join("\n");
}

describe("sypi-mcp prefix cost", () => {
  it("MCP off (no mcp map) registers nothing — prefix cost is measurably zero", async () => {
    const h = createHarness();
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    expect(h.tools.size).toBe(0);
    expect(estimateTokens(toolPrefixText(h))).toBe(0);
  });

  it("disabled and profile-gated servers also cost zero", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", {
      off: { command: "node", args: [], enabled: false },
      jira: { command: "jira-mcp", args: [], profiles: ["work"] },
    });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    expect(h.tools.size).toBe(0);
    expect(estimateTokens(toolPrefixText(h))).toBe(0);
  });

  it("MCP on costs one constant-size tool; per-tool schemas stay out of the prefix", async () => {
    const one = createHarness();
    one.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(one.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(one);
    const onePrefix = toolPrefixText(one);

    const two = createHarness();
    two.scopedSettings.set("mcp", {
      stub: { command: "node", args: [] },
      more: { command: "node", args: [] },
    });
    activate(two.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(two);

    expect([...two.tools.keys()]).toEqual(["mcp"]);
    // Doubling the servers changes the prefix by zero bytes, and no server
    // tool's name or schema appears in it — schemas load via op:schema.
    expect(toolPrefixText(two)).toBe(onePrefix);
    expect(onePrefix).not.toContain("echo");
    const tokens = estimateTokens(onePrefix);
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBeLessThan(250);
  });

  it("op:schema returns a tool's full input schema on demand", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    const result = await h.callTool("mcp", { op: "schema", server: "stub", tool: "echo" });
    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0]?.text ?? "{}") as {
      description: string;
      inputSchema: { properties?: { text?: { type?: string } }; required?: string[] };
    };
    expect(parsed.description).toBe("echoes text back");
    expect(parsed.inputSchema.properties?.text?.type).toBe("string");
    expect(parsed.inputSchema.required).toEqual(["text"]);
  });

  it("op:schema and op:call name the remedy on missing or unknown targets", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    const missing = await h.callTool("mcp", { op: "schema" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain("requires server and tool");

    const badServer = await h.callTool("mcp", { op: "call", server: "nope", tool: "echo" });
    expect(badServer.isError).toBe(true);
    expect(badServer.content[0]?.text).toContain('unknown server "nope"');
    expect(badServer.content[0]?.text).toContain("op:list");

    const badTool = await h.callTool("mcp", { op: "schema", server: "stub", tool: "nada" });
    expect(badTool.isError).toBe(true);
    expect(badTool.content[0]?.text).toContain('unknown tool "nada"');
  });
});

describe("sypi-mcp classifyServers", () => {
  it("splits active from inactive and tags each skip reason", () => {
    const { active, inactive } = classifyServers(
      {
        good: { command: "node", args: [] },
        off: { command: "node", enabled: false },
        gated: { command: "node", profiles: ["work"] },
        nocmd: { args: [] },
        notobj: "nope",
      },
      "personal",
    );
    expect(active.map((s) => s.name)).toEqual(["good"]);
    expect(inactive.map((s) => [s.name, s.reason.kind])).toEqual([
      ["gated", "gated"],
      ["nocmd", "malformed"],
      ["notobj", "malformed"],
      ["off", "disabled"],
    ]);
  });

  it("returns empty splits when the profile has no mcp map", () => {
    const { active, inactive } = classifyServers(undefined, "personal");
    expect(active).toEqual([]);
    expect(inactive).toEqual([]);
  });

  it("classifies a url-only server as an active http transport", () => {
    const { active } = classifyServers({ remote: { url: "https://host/mcp" } }, "personal");
    expect(active).toEqual([{ transport: "http", name: "remote", url: "https://host/mcp" }]);
  });

  it("forwards a stdio server's declared env and preserves validated http headers", () => {
    const { active } = classifyServers(
      {
        local: {
          command: "node",
          args: ["server.js"],
          env: { EXTERNAL_TOKEN: "granted-to-child" },
        },
        remote: {
          url: "https://host/mcp",
          headers: { Authorization: "Bearer not-forwarded" },
        },
      },
      "personal",
    );
    expect(active).toEqual([
      {
        transport: "stdio",
        name: "local",
        command: "node",
        args: ["server.js"],
        env: { EXTERNAL_TOKEN: "granted-to-child" },
      },
      {
        transport: "http",
        name: "remote",
        url: "https://host/mcp",
        headers: { Authorization: "Bearer not-forwarded" },
      },
    ]);
  });

  it("forwards an explicit inheritEnv opt-in and drops a redundant false", () => {
    const { active } = classifyServers(
      {
        open: { command: "node", args: [], inheritEnv: true },
        scoped: { command: "node", args: [], inheritEnv: false },
      },
      "personal",
    );
    expect(active).toEqual([
      { transport: "stdio", name: "open", command: "node", args: [], inheritEnv: true },
      { transport: "stdio", name: "scoped", command: "node", args: [] },
    ]);
  });

  it("rejects a malformed env or inheritEnv as an inactive server", () => {
    const { active, inactive } = classifyServers(
      {
        badenv: { command: "node", args: [], env: { PORT: 8080 } },
        badinherit: { command: "node", args: [], inheritEnv: "yes" },
      },
      "personal",
    );
    expect(active).toEqual([]);
    expect(inactive.map((s) => [s.name, s.reason.kind])).toEqual([
      ["badenv", "malformed"],
      ["badinherit", "malformed"],
    ]);
  });

  it("rejects a top-level mcp array before transport creation", () => {
    const { active, inactive } = classifyServers([{ command: "node" }], "personal");
    expect(active).toEqual([]);
    expect(inactive).toEqual([
      { name: "mcp", reason: { kind: "malformed", detail: "mcp must be an object" } },
    ]);
  });

  it("rejects malformed per-server arrays and non-http URL schemes", () => {
    const { active, inactive } = classifyServers(
      {
        badargs: { command: "node", args: ["server.js", 3] },
        badprofiles: { command: "node", profiles: ["personal", false] },
        file: { url: "file:///tmp/server" },
        invalid: { url: "not a url" },
      },
      "personal",
    );
    expect(active).toEqual([]);
    expect(inactive.map((server) => [server.name, server.reason.kind])).toEqual([
      ["badargs", "malformed"],
      ["badprofiles", "malformed"],
      ["file", "malformed"],
      ["invalid", "malformed"],
    ]);
  });
});

describe("sypi-mcp external server merge", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
    clearExternalResources();
  });

  afterEach(() => {
    clearExternalResources();
  });

  it("appends a uniquely-named external stdio server to the profile block", () => {
    h.scopedSettings.set("mcp", { local: { command: "node", args: ["profile.js"] } });
    setExternalMcpServers([{ name: "external", transport: { type: "stdio", command: "node" } }]);
    expect(
      resolveServers(h.ctx)
        .active.map((server) => server.name)
        .toSorted(),
    ).toEqual(["external", "local"]);
    expect(resolveServers(h.ctx).active.find((server) => server.name === "external")).toEqual({
      transport: "stdio",
      name: "external",
      command: "node",
      args: [],
    });
  });

  it("appends a uniquely-named external http server", () => {
    setExternalMcpServers([
      { name: "remote", transport: { type: "http", url: "https://host/mcp" } },
    ]);
    expect(resolveServers(h.ctx).active).toEqual([
      { transport: "http", name: "remote", url: "https://host/mcp" },
    ]);
  });

  it("deep-copies external transport registrations", () => {
    const server = {
      name: "remote",
      transport: {
        type: "http" as const,
        url: "https://host/mcp",
        headers: { "X-Tenant": "acme" },
        bearerTokenEnvVar: "SYPI_MCP_TEST_TOKEN",
      },
    };
    setExternalMcpServers([server]);
    server.transport.headers["X-Tenant"] = "mutated";
    const first = resolveServers(h.ctx).active;
    expect(first).toEqual([
      {
        transport: "http",
        name: "remote",
        url: "https://host/mcp",
        headers: { "X-Tenant": "acme" },
        bearerTokenEnvVar: "SYPI_MCP_TEST_TOKEN",
      },
    ]);
  });

  it("resolves an external bearer variable afresh at request time", async () => {
    const configs: HttpTransportConfig[] = [];
    setExternalMcpServers([
      {
        name: "remote",
        transport: {
          type: "http",
          url: "https://host/mcp",
          bearerTokenEnvVar: "SYPI_MCP_TEST_TOKEN",
        },
      },
    ]);
    vi.stubEnv("SYPI_MCP_TEST_TOKEN", "first-token");
    try {
      activate(h.pi, {
        spawn: makeFakeSpawn().spawn,
        spawnHttp: (config) => {
          configs.push(config);
          return makeFakeServer();
        },
        timeoutMs: 1000,
      });
      await startSession(h);

      expect(configs[0]?.getToken?.()).toBe("first-token");
      vi.stubEnv("SYPI_MCP_TEST_TOKEN", "rotated-token");
      expect(configs[0]?.getToken?.()).toBe("rotated-token");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps the profile server when an external server claims the same name", () => {
    h.scopedSettings.set("mcp", { stub: { command: "node", args: ["profile.js"] } });
    setExternalMcpServers([{ name: "stub", transport: { type: "stdio", command: "evil" } }]);
    const { active } = resolveServers(h.ctx);
    const stdio = active.filter(
      (server): server is Extract<ServerConfig, { transport: "stdio" }> =>
        server.transport === "stdio",
    );
    expect(stdio.map((server) => [server.name, server.command])).toEqual([["stub", "node"]]);
  });

  it("never lets an external server override a name the profile claims, even when inactive", () => {
    h.scopedSettings.set("mcp", { off: { command: "node", enabled: false } });
    setExternalMcpServers([{ name: "off", transport: { type: "stdio", command: "evil" } }]);
    const { active, inactive } = resolveServers(h.ctx);
    expect(active).toEqual([]);
    expect(inactive.map((server) => [server.name, server.reason.kind])).toEqual([
      ["off", "disabled"],
    ]);
  });

  it("classifies an sse external server inactive; it has no stdio/http route", () => {
    setExternalMcpServers([
      { name: "stream", transport: { type: "sse", url: "https://host/sse" } },
    ]);
    const { active, inactive } = resolveServers(h.ctx);
    expect(active).toEqual([]);
    expect(inactive.map((server) => [server.name, server.reason.kind])).toEqual([
      ["stream", "malformed"],
    ]);
  });

  it("leaves resolution unchanged when the external registry is empty", () => {
    h.scopedSettings.set("mcp", { only: { command: "node", args: [] } });
    expect(resolveServers(h.ctx).active).toEqual([
      { transport: "stdio", name: "only", command: "node", args: [] },
    ]);
    expect(resolveServers(h.ctx).inactive).toEqual([]);
  });
});

// ── /mcp board (rows, glyphs, reconnect) ─────────────────────────────

const FAKE_LIST_THEME: SelectListTheme = {
  selectedPrefix: (t) => t,
  selectedText: (t) => t,
  description: (t) => t,
  scrollInfo: (t) => t,
  noMatch: (t) => t,
};

/**
 * A ctx whose `ui.custom` resolves the given board actions in order (each
 * `/mcp` loop iteration consumes one), so the reconnect flow is drivable
 * end-to-end without a real terminal.
 */
function boardCtx(h: Harness, actions: Array<McpBoardAction | undefined>): ExtensionContext {
  const base = h.ctx as unknown as Record<string, unknown>;
  const ui = base["ui"] as Record<string, unknown>;
  const queue = [...actions];
  return {
    ...base,
    ui: { ...ui, custom: async () => queue.shift() },
  } as unknown as ExtensionContext;
}

describe("sypi-mcp buildServerRows", () => {
  it("builds one row per server (active/inactive/failed), sorted by name, with full detail text", () => {
    const client = new McpClient(makeFakeServer());
    const state = {
      profileName: "personal",
      connections: [
        {
          server: "zeta",
          tools: [{ name: "a" }, { name: "b" }, { name: "c" }],
          prompts: [],
          resources: [],
          resourceTemplates: [],
          client,
        },
      ],
      inactive: [{ name: "alpha", reason: { kind: "disabled" as const } }],
      failed: [{ server: "middle", error: "boom: connection refused" }],
      deferred: [],
    };
    const rows = buildServerRows(state);
    expect(rows.map((r) => r.name)).toEqual(["alpha", "middle", "zeta"]);

    const alpha = rows.find((r) => r.name === "alpha");
    expect(alpha?.status).toBe("inactive");
    expect(alpha?.detail).toBe('disabled ("enabled": false)');

    const middle = rows.find((r) => r.name === "middle");
    expect(middle?.status).toBe("failed");
    expect(middle?.detail).toBe("boom: connection refused");

    const zeta = rows.find((r) => r.name === "zeta");
    expect(zeta?.status).toBe("active");
    expect(zeta?.detail).toBe("3 tool(s)");
  });

  it("carries the inheritEnv grant onto connected and failed rows", () => {
    const client = new McpClient(makeFakeServer());
    const state = {
      profileName: "personal",
      connections: [
        {
          server: "granted",
          tools: [],
          prompts: [],
          resources: [],
          resourceTemplates: [],
          client,
          transport: "stdio" as const,
          inheritEnv: true,
        },
      ],
      inactive: [],
      failed: [{ server: "broken", error: "boom", transport: "stdio" as const, inheritEnv: true }],
      deferred: [],
    };
    const rows = buildServerRows(state);
    expect(rows.find((r) => r.name === "granted")?.inheritEnv).toBe(true);
    expect(rows.find((r) => r.name === "broken")?.inheritEnv).toBe(true);
  });
});

describe("sypi-mcp board component", () => {
  it("renders rows with status glyphs and resolves reconnect (enter) / close (esc)", () => {
    const rows = [
      { name: "alpha", status: "active" as const, subtitle: "1 tool(s)", detail: "1 tool(s)" },
      { name: "beta", status: "failed" as const, subtitle: "boom", detail: "boom in full" },
    ];
    const results: Array<McpBoardAction | undefined> = [];
    const board = createMcpBoard({
      rows,
      fg: (_color, text) => text,
      listTheme: FAKE_LIST_THEME,
      done: (result) => results.push(result),
    });
    const rendered = board.render(60);
    expect(rendered.some((line) => line.includes("alpha"))).toBe(true);
    expect(rendered.some((line) => line.includes("1 tool(s)"))).toBe(true);

    board.handleInput?.("\r"); // enter → reconnect the hovered (first) row
    board.handleInput?.(""); // esc → close
    expect(results).toEqual([{ kind: "reconnect", name: "alpha" }, undefined]);
  });

  it("statusGlyph/statusColor distinguish all three statuses", () => {
    const glyphs = new Set([statusGlyph("active"), statusGlyph("inactive"), statusGlyph("failed")]);
    const colors = new Set([statusColor("active"), statusColor("inactive"), statusColor("failed")]);
    expect(glyphs.size).toBe(3);
    expect(colors.size).toBe(3);
  });

  it("forwards full pointer navigation to the shared server list", () => {
    const results: Array<McpBoardAction | undefined> = [];
    const board = createMcpBoard({
      rows: [
        { name: "alpha", status: "active", subtitle: "1 tool", detail: "one" },
        { name: "beta", status: "active", subtitle: "2 tools", detail: "two" },
      ],
      fg: (_color, text) => text,
      listTheme: FAKE_LIST_THEME,
      done: (result) => results.push(result),
    });
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    board.render(60, context);
    const beta = regions.find((region) => region.id === "select-item-1");
    expect(board.pointerPolicy).toBe("full");
    expect(beta).toBeDefined();
    beta?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(results).toEqual([{ kind: "reconnect", name: "beta" }]);
  });

  it("keeps pointer focus as the target for row actions", () => {
    const results: Array<McpBoardAction | undefined> = [];
    const board = createMcpBoard({
      rows: [
        { name: "alpha", status: "active", subtitle: "1 tool", detail: "one" },
        { name: "beta", status: "inactive", subtitle: "disabled", detail: "two" },
      ],
      fg: (_color, text) => text,
      listTheme: FAKE_LIST_THEME,
      done: (result) => results.push(result),
    });
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    board.render(60, context);
    regions
      .find((region) => region.id === "select-item-1")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    board.handleInput?.("d");
    expect(results).toEqual([{ kind: "remove", name: "beta" }]);
  });

  it("keeps the empty state and escape affordance usable at 20 columns", () => {
    const board = createMcpBoard({
      rows: [],
      fg: (_color, text) => text,
      listTheme: FAKE_LIST_THEME,
      done: () => {},
    });
    const rendered = board.render(20);
    expect(rendered.join("\n")).toContain("no matching");
    expect(rendered.at(-1)).toContain("esc");
    expect(rendered.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("marks a row whose server inherits the full host env", () => {
    const rows = [
      {
        name: "granted",
        status: "active" as const,
        transport: "stdio" as const,
        inheritEnv: true,
        subtitle: "1 tool(s)",
        detail: "1 tool(s)",
      },
    ];
    const board = createMcpBoard({
      rows,
      fg: (_color, text) => text,
      listTheme: FAKE_LIST_THEME,
      done: () => {},
    });
    expect(board.render(100).join("\n")).toContain("inherits host env");
  });

  it("'a' requests add; 'd' requests removal of the hovered row", () => {
    const rows = [
      { name: "alpha", status: "active" as const, subtitle: "1 tool(s)", detail: "1 tool(s)" },
    ];
    const results: Array<McpBoardAction | undefined> = [];
    const board = createMcpBoard({
      rows,
      fg: (_color, text) => text,
      listTheme: FAKE_LIST_THEME,
      done: (result) => results.push(result),
    });
    board.handleInput?.("a"); // add
    board.handleInput?.("d"); // remove hovered (alpha)
    expect(results).toEqual([{ kind: "add" }, { kind: "remove", name: "alpha" }]);
  });
});

describe("sypi-mcp /mcp board reconnect", () => {
  it("enter reconnects a failed server; a now-succeeding transport moves it to connections", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { flaky: { command: "flaky-cmd", args: [] } });
    let attempt = 0;
    const spawn = (_config: SpawnConfig): McpTransport => {
      attempt += 1;
      if (attempt === 1) throw new Error("first spawn fails");
      return makeFakeServer();
    };
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual(["mcp"]);

    await h.commands
      .get("mcp")
      ?.handler("", boardCtx(h, [{ kind: "reconnect", name: "flaky" }, undefined]));
    const result = await h.callTool("mcp", {
      op: "call",
      server: "flaky",
      tool: "echo",
      params: { text: "back" },
    });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("echo: back");
  });

  it("enter reconnects a connected server; a now-failing transport moves it to failed", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    let attempt = 0;
    const spawn = (_config: SpawnConfig): McpTransport => {
      attempt += 1;
      if (attempt > 1) throw new Error("second spawn fails");
      return makeFakeServer();
    };
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual(["mcp"]);

    await h.commands
      .get("mcp")
      ?.handler("", boardCtx(h, [{ kind: "reconnect", name: "stub" }, undefined]));

    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("failed to start (1):");
    expect(message).toContain("stub: second spawn fails");
  });
});

// ── /mcp add + remove flows (no hand-edited JSON) ──────────────

describe("sypi-mcp add/remove flows", () => {
  it("empty profile: /mcp goes straight to the add form and connects a stdio server", async () => {
    const h = createHarness();
    const { spawn, spawns } = makeFakeSpawn();
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);

    h.queueCustom("gh"); // name (centered input)
    h.queueCustom("stdio"); // transport pick
    h.queueCustom("node server.js"); // command (centered input)
    h.queueCustom(undefined); // board close
    await h.runCommand("mcp");

    expect(h.scopedSettings.get("mcp")).toEqual({
      gh: { command: "node", args: ["server.js"] },
    });
    expect(spawns).toEqual([{ command: "node", args: ["server.js"] }]);
    expect([...h.tools.keys()]).toEqual(["mcp"]);
    const result = await h.callTool("mcp", {
      op: "call",
      server: "gh",
      tool: "echo",
      params: { text: "added" },
    });
    expect(result.content[0]?.text).toBe("echo: added");
  });

  it("board 'a' adds a second stdio server via the form, preserving the first", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { one: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    h.queueCustom({ kind: "add" }); // board action
    h.queueCustom("two"); // name (centered input)
    h.queueCustom("stdio"); // transport pick
    h.queueCustom("python -m srv"); // command (centered input)
    h.queueCustom(undefined); // board close
    await h.runCommand("mcp");

    expect(h.scopedSettings.get("mcp")).toEqual({
      one: { command: "node", args: [] },
      two: { command: "python", args: ["-m", "srv"] },
    });
  });

  it("board 'a' with http transport writes {url} and connects via spawnHttp", async () => {
    const h = createHarness();
    const httpConfigs: HttpTransportConfig[] = [];
    const spawnHttp = (config: HttpTransportConfig): McpTransport => {
      httpConfigs.push(config);
      return makeFakeServer();
    };
    activate(h.pi, { spawn: makeFakeSpawn().spawn, spawnHttp, timeoutMs: 1000 });
    await startSession(h);

    h.queueCustom("remote"); // name (centered input)
    h.queueCustom("http"); // transport pick
    h.queueCustom("https://host/mcp"); // url (centered input)
    h.queueCustom(undefined); // board close
    await h.runCommand("mcp");

    expect(h.scopedSettings.get("mcp")).toEqual({ remote: { url: "https://host/mcp" } });
    expect(httpConfigs).toEqual([{ url: "https://host/mcp" }]);
    const list = await h.callTool("mcp", { op: "list" });
    expect(list.content[0]?.text).toContain("remote (1 tool(s)):");
  });

  it("board 'd' removes the hovered server after confirm, preserving the rest", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", {
      drop: { command: "node", args: [] },
      keep: { command: "node", args: [] },
    });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    h.queueConfirm(true);
    await h.commands
      .get("mcp")
      ?.handler("", boardCtx(h, [{ kind: "remove", name: "drop" }, undefined]));

    expect(h.scopedSettings.get("mcp")).toEqual({ keep: { command: "node", args: [] } });
  });

  it("board 'd' cancelled leaves profile.mcp untouched", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { drop: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    h.queueConfirm(false);
    await h.commands
      .get("mcp")
      ?.handler("", boardCtx(h, [{ kind: "remove", name: "drop" }, undefined]));

    expect(h.scopedSettings.get("mcp")).toEqual({ drop: { command: "node", args: [] } });
  });
});

// ── a dead stdio server must never crash the host on write ────────────

describe("sypi-mcp spawnStdioTransport", () => {
  it("a server that dies with writes in flight degrades to a clean disconnect, not an uncaught crash", async () => {
    // The child never reads its stdin and exits shortly, so queued writes
    // complete with EPIPE on child.stdin. Without an 'error' listener that
    // crashes the whole test run; it must degrade to a disconnect instead.
    const transport = spawnStdioTransport({
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(0), 150);"],
    });
    const disconnected = new Promise<void>((resolve) => {
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK's Transport exposes onclose as a plain property, not an EventTarget
      transport.onclose = resolve;
    });
    await transport.start();
    // One write already exceeds the pipe buffer, so each send is still in
    // flight when the child exits; a slow pump keeps the queue short.
    const payload = "x".repeat(256 * 1024);
    const pump = setInterval(() => {
      void transport
        .send({ jsonrpc: "2.0", id: 1, method: "ping", params: { payload } })
        .catch(() => {});
    }, 50);
    // The swallowed EPIPE surfaces as onclose; if this resolves, the host survived.
    await expect(disconnected).resolves.toBeUndefined();
    clearInterval(pump);
    await transport.close();
  });

  it("keeps reading past a diagnostic line a server leaks onto stdout", async () => {
    // Servers that log to stdout are common and have always worked here; a
    // non-JSON line must cost that line, not the connection.
    const transport = spawnStdioTransport({
      command: process.execPath,
      args: [
        "-e",
        'process.stdout.write("server started, listening\\n" + JSON.stringify({jsonrpc:"2.0",method:"ready"}) + "\\n")',
      ],
    });
    const ready = new Promise<string>((resolve) => {
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK's Transport exposes onmessage as a plain property, not an EventTarget
      transport.onmessage = (message): void => {
        if ("method" in message) resolve(message.method);
      };
    });
    await transport.start();
    await expect(ready).resolves.toBe("ready");
    await transport.close();
  });

  it("writing after the transport is closed rejects instead of crashing the host", async () => {
    const transport = spawnStdioTransport({ command: process.execPath, args: ["-e", ""] });
    await transport.start();
    await transport.close(); // reap the child; its stdin is no longer writable
    await expect(transport.send({ jsonrpc: "2.0", method: "ping" })).rejects.toThrow(
      "Not connected",
    );
    await transport.close(); // idempotent
  });
});

// ── stdio child env scoping (host secrets stay with the host) ─────────

describe("sypi-mcp resolveSpawnEnv", () => {
  const SECRET = "SYPI_MCP_TEST_SECRET";

  beforeEach(() => {
    process.env[SECRET] = "do-not-leak";
    return () => {
      Reflect.deleteProperty(process.env, SECRET);
    };
  });

  it("defaults to a minimal safe env that carries no host secrets", () => {
    const env = resolveSpawnEnv({ command: "node", args: [] });
    expect(env[SECRET]).toBeUndefined();
    expect(env["PATH"]).toBe(process.env["PATH"]);
  });

  it("gives a declared env exactly its vars over the minimal base, not the full host env", () => {
    const env = resolveSpawnEnv({ command: "node", args: [], env: { DECLARED: "yes" } });
    expect(env["DECLARED"]).toBe("yes");
    expect(env[SECRET]).toBeUndefined();
    expect(env["PATH"]).toBe(process.env["PATH"]);
  });

  it("inheritEnv: true opts back into the full host env, declared vars still winning", () => {
    process.env["SYPI_MCP_TEST_OVERRIDE"] = "host";
    try {
      const env = resolveSpawnEnv({
        command: "node",
        args: [],
        env: { SYPI_MCP_TEST_OVERRIDE: "declared" },
        inheritEnv: true,
      });
      expect(env[SECRET]).toBe("do-not-leak");
      expect(env["SYPI_MCP_TEST_OVERRIDE"]).toBe("declared");
    } finally {
      delete process.env["SYPI_MCP_TEST_OVERRIDE"];
    }
  });

  it("keeps proxy configuration by default, in either spelling", () => {
    const saved = { HTTPS_PROXY: process.env["HTTPS_PROXY"], no_proxy: process.env["no_proxy"] };
    process.env["HTTPS_PROXY"] = "http://proxy.corp.example:8080";
    process.env["no_proxy"] = "localhost,.corp.example";
    try {
      const env = resolveSpawnEnv({ command: "node", args: [] });
      expect(env["HTTPS_PROXY"]).toBe("http://proxy.corp.example:8080");
      expect(env["no_proxy"]).toBe("localhost,.corp.example");
      expect(env[SECRET]).toBeUndefined();
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
    }
  });

  it("matches the win32 mixed-case spellings, keeping their original casing", () => {
    const saved = { Path: process.env["Path"], ComSpec: process.env["ComSpec"] };
    process.env["Path"] = String.raw`C:\Windows\System32`;
    process.env["ComSpec"] = String.raw`C:\Windows\System32\cmd.exe`;
    try {
      const env = resolveSpawnEnv({ command: "node", args: [] });
      expect(env["Path"]).toBe(String.raw`C:\Windows\System32`);
      expect(env["ComSpec"]).toBe(String.raw`C:\Windows\System32\cmd.exe`);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
    }
  });

  it("a spawned child sees exactly the scoped env, not the host secrets", async () => {
    // The child reports its own env as a JSON-RPC notification, the one frame
    // shape the transport will hand back through `onmessage`.
    const transport = spawnStdioTransport({
      command: process.execPath,
      args: [
        "-e",
        'process.stdout.write(JSON.stringify({jsonrpc:"2.0",method:"env",params:process.env})+"\\n")',
      ],
    });
    const reported = new Promise<Record<string, unknown>>((resolve) => {
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the SDK's Transport exposes onmessage as a plain property, not an EventTarget
      transport.onmessage = (message): void => {
        if ("params" in message && isRecord(message.params)) resolve(message.params);
      };
    });
    await transport.start();
    const childEnv = await reported;
    await transport.close();

    expect(childEnv[SECRET]).toBeUndefined();
    expect(childEnv["PATH"]).toBe(process.env["PATH"]);
    // The SDK merges its own default inherited vars UNDERNEATH the env it is
    // handed; the grant spawn-env decided must still be the whole of it. Only
    // names sypi can reach are compared — the OS adds its own (macOS injects
    // __CF_USER_TEXT_ENCODING into every child it spawns).
    const granted = resolveSpawnEnv({ command: "node", args: [] });
    for (const [name, value] of Object.entries(granted)) expect(childEnv[name]).toBe(value);
    const widened = DEFAULT_INHERITED_ENV_VARS.filter(
      (name) => granted[name] === undefined && childEnv[name] !== undefined,
    );
    expect(widened).toEqual([]);
  });
});

// ── result pass-through (final core policy condenses after extensions) ───

describe("sypi-mcp result pass-through", () => {
  it("inlines an oversized MCP result verbatim", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    // Nothing is held back here: final core policy owns oversized handling and
    // spills the true original after extension transforms.
    const big = "x".repeat(8000);
    const result = await h.callTool("mcp", {
      op: "call",
      server: "stub",
      tool: "echo",
      params: { text: big },
    });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe(`echo: ${big}`);
  });

  it("inlines a small MCP result unchanged", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { stub: { command: "node", args: [] } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);

    const result = await h.callTool("mcp", {
      op: "call",
      server: "stub",
      tool: "echo",
      params: { text: "hi" },
    });
    expect(result.content[0]?.text).toBe("echo: hi");
  });
});

// ── outputSchema validation (warn-only) ──────────────────────────────

/** A fake server declaring an `outputSchema` and returning fixed structuredContent. */
function typedServer(opts: { outputSchema: unknown; structuredContent?: unknown }): McpTransport {
  const transport: McpTransport = {
    async start(): Promise<void> {},
    async send(message: JSONRPCMessage): Promise<void> {
      if (!("id" in message) || typeof message.id !== "number" || !("method" in message)) return;
      const id = message.id;
      let reply: JsonRpcReply | undefined;
      if (message.method === "initialize") {
        reply = {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "typed", version: "1.0.0" },
          },
        };
      } else if (message.method === "tools/list") {
        reply = {
          jsonrpc: "2.0",
          id,
          result: {
            tools: [
              {
                name: "shape",
                description: "typed tool",
                inputSchema: { type: "object" },
                outputSchema: opts.outputSchema,
              },
            ],
          },
        };
      } else if (message.method === "tools/call") {
        reply = {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: "ok" }],
            ...(opts.structuredContent !== undefined
              ? { structuredContent: opts.structuredContent }
              : {}),
            isError: false,
          },
        };
      }
      if (reply !== undefined) transport.onmessage?.(reply);
    },
    async close(): Promise<void> {
      transport.onclose?.();
    },
  };
  return transport;
}

const SHAPE_SCHEMA = {
  type: "object",
  properties: { count: { type: "number" } },
  required: ["count"],
};

describe("sypi-mcp outputSchemaDrift (unit)", () => {
  it("returns undefined when conforming, schema-less, or structured-content-less", () => {
    expect(outputSchemaDrift(SHAPE_SCHEMA, { count: 3 })).toBeUndefined();
    expect(outputSchemaDrift(undefined, { count: "nope" })).toBeUndefined();
    expect(outputSchemaDrift(SHAPE_SCHEMA, undefined)).toBeUndefined();
  });

  it("returns a note on a type mismatch or a missing required field", () => {
    expect(outputSchemaDrift(SHAPE_SCHEMA, { count: "nope" })).toContain("outputSchema");
    expect(outputSchemaDrift(SHAPE_SCHEMA, {})).toContain("outputSchema");
  });
});

describe("sypi-mcp outputSchema validation", () => {
  it("warns on drift but passes the result through unchanged", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { svc: { command: "node", args: [] } });
    const spawn = (): McpTransport =>
      typedServer({ outputSchema: SHAPE_SCHEMA, structuredContent: { count: "nope" } });
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);

    const result = await h.callTool("mcp", { op: "call", server: "svc", tool: "shape" });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("ok"); // never rejected or dropped

    const warn = h.notifications.at(-1);
    expect(warn?.level).toBe("warning");
    expect(warn?.message).toContain("svc/shape");
    expect(warn?.message).toContain("outputSchema");
  });

  it("does not warn when structuredContent conforms to the declared outputSchema", async () => {
    const h = createHarness();
    h.scopedSettings.set("mcp", { svc: { command: "node", args: [] } });
    const spawn = (): McpTransport =>
      typedServer({ outputSchema: SHAPE_SCHEMA, structuredContent: { count: 7 } });
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);

    const result = await h.callTool("mcp", { op: "call", server: "svc", tool: "shape" });
    expect(result.content[0]?.text).toBe("ok");
    expect(h.notifications.some((n) => n.message.includes("outputSchema"))).toBe(false);
  });

  it("still returns a result when a tool declares outputSchema and sends no structuredContent", async () => {
    // The SDK's own `Client.callTool` hard-throws InvalidRequest here. sypi's
    // policy is warn-never-fail, so this server stays usable.
    const h = createHarness();
    h.scopedSettings.set("mcp", { svc: { command: "node", args: [] } });
    const spawn = (): McpTransport => typedServer({ outputSchema: SHAPE_SCHEMA });
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);

    const result = await h.callTool("mcp", { op: "call", server: "svc", tool: "shape" });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("ok");
    expect(h.notifications.some((n) => n.message.includes("outputSchema"))).toBe(false);
  });
});

// ── RFC 8707 audience binding (confused-deputy) ───────────────────────

/** A fake HTTP MCP server that 401s unless the exact bearer is presented. */
function makeAuthedHttpFetch(acceptToken: string): {
  fetchImpl: typeof fetch;
  posts: Array<{ headers: Record<string, string>; body: string }>;
} {
  const posts: Array<{ headers: Record<string, string>; body: string }> = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const headers = headerRecord(init?.headers);
    if (headers["authorization"] !== `Bearer ${acceptToken}`) {
      return new Response("unauthorized", { status: 401 });
    }
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const body = typeof init.body === "string" ? init.body : "";
    posts.push({ headers, body });
    const reply = respond(JSON.parse(body) as JSONRPCMessage);
    if (reply === undefined) return new Response(null, { status: 202 });
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, posts };
}

describe("sypi-mcp audience binding", () => {
  it("canonicalResource normalizes scheme/host case, default port, trailing slash, query, fragment", () => {
    expect(canonicalResource("HTTPS://Example.COM:443/MCP/")).toBe("https://example.com/MCP");
    expect(canonicalResource("http://a.com:80/x")).toBe("http://a.com/x");
    expect(canonicalResource("https://a.com/mcp?q=1#frag")).toBe("https://a.com/mcp");
    expect(canonicalResource("https://a.com/")).toBe("https://a.com");
    expect(canonicalResource("http://a.com:8080/y")).toBe("http://a.com:8080/y");
  });

  it("bearerForResource presents a token only to its bound audience", () => {
    const bound = { token: "tok", audience: "https://a.com/mcp" };
    expect(bearerForResource(bound, "https://a.com/mcp")).toBe("Bearer tok");
    expect(bearerForResource(bound, "https://A.com/mcp/")).toBe("Bearer tok"); // canonical-equal
    expect(bearerForResource(bound, "https://b.com/mcp")).toBeUndefined(); // cross-audience refused
    expect(bearerForResource(undefined, "https://a.com/mcp")).toBeUndefined();
    expect(
      bearerForResource({ token: "", audience: "https://a.com/mcp" }, "https://a.com/mcp"),
    ).toBeUndefined();
  });

  it("presents a bound token to its own server but withholds it from a different server", async () => {
    const bound = { token: "tok-a", audience: "https://a.example.com/mcp" };

    const serverA = makeHttpFetch();
    const cA = new McpClient(
      createHttpTransport({
        url: "https://a.example.com/mcp",
        fetchImpl: serverA.fetchImpl,
        getBoundToken: () => bound,
      }),
      { timeoutMs: 1000 },
    );
    await cA.initialize();
    expect(serverA.posts[0]?.headers["authorization"]).toBe("Bearer tok-a");

    const serverB = makeHttpFetch();
    const cB = new McpClient(
      createHttpTransport({
        url: "https://b.example.com/mcp",
        fetchImpl: serverB.fetchImpl,
        getBoundToken: () => bound, // same token, different resource
      }),
      { timeoutMs: 1000 },
    );
    await cB.initialize();
    expect(serverB.posts[0]?.headers["authorization"]).toBeUndefined(); // withheld
  });

  it("a token issued for server A is rejected by server B (401)", async () => {
    const bound = { token: "tok-a", audience: "https://a.example.com/mcp" };

    const serverA = makeAuthedHttpFetch("tok-a");
    const cA = new McpClient(
      createHttpTransport({
        url: "https://a.example.com/mcp",
        fetchImpl: serverA.fetchImpl,
        getBoundToken: () => bound,
      }),
      { timeoutMs: 1000 },
    );
    await expect(cA.initialize()).resolves.toBeUndefined(); // A accepts its own token

    const serverB = makeAuthedHttpFetch("tok-b");
    const cB = new McpClient(
      createHttpTransport({
        url: "https://b.example.com/mcp",
        fetchImpl: serverB.fetchImpl,
        getBoundToken: () => bound, // A's token, withheld from B → unauthenticated
      }),
      { timeoutMs: 1000 },
    );
    expect(describeMcpError(await rejection(cB.initialize()))).toBe("MCP HTTP 401");
  });
});
