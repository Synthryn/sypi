import type { ExtensionContext } from "@synthryn/sypi-coding-agent";
import type { SelectListTheme } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { estimateTokens } from "@synthryn/sypi-ai";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import { bearerForResource, canonicalResource } from "./audience.ts";
import type { McpBoardAction } from "./board.ts";
import { createMcpBoard, statusColor, statusGlyph } from "./board.ts";
import {
  createHttpTransport,
  McpClient,
  parseSseData,
  PROTOCOL_VERSION,
  resolveSpawnEnv,
  spawnStdioTransport,
} from "./client.ts";
import type { HttpTransportConfig, McpTransport, SpawnConfig } from "./client.ts";
import { activate, buildServerRows, classifyServers, resolveServers } from "./index.ts";
import { encodeMessage, MessageDecoder } from "./rpc.ts";
import type { JsonRpcMessage, JsonRpcResponse } from "./rpc.ts";
import { outputSchemaDrift } from "./validate.ts";

it("uses the public package tool-card helpers", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).toContain("@synthryn/sypi-coding-agent/extension-api");
  expect(source).not.toContain("core/toolcard.ts");
});

/** Answer the MCP subset with canned results; drives the fake server below. */
function respond(message: JsonRpcMessage): JsonRpcResponse | undefined {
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
    const params = message.params;
    const args =
      typeof params === "object" && params !== null && "arguments" in params
        ? (params as { name?: unknown; arguments?: { text?: unknown } })
        : {};
    if (args.name === "boom") {
      return { jsonrpc: "2.0", id, error: { code: -32000, message: "tool blew up" } };
    }
    const text = typeof args.arguments?.text === "string" ? args.arguments.text : "";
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
 * In-memory MCP server: decodes frames with the real codec and replies via
 * `respond`. No subprocess, no timers — responses are delivered synchronously
 * through the same NDJSON path a real server uses.
 */
function makeFakeServer(): McpTransport {
  const decoder = new MessageDecoder();
  let dataListener: ((chunk: string) => void) | undefined;
  const transport: McpTransport = {
    send(frame: string): void {
      for (const message of decoder.push(frame)) {
        const reply = respond(message);
        if (reply !== undefined && dataListener !== undefined) dataListener(encodeMessage(reply));
      }
    },
    onData(listener: (chunk: string) => void): void {
      dataListener = listener;
    },
    onClose(): void {},
    close(): void {},
  };

  return transport;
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

function silentServer(): McpTransport {
  return { send(): void {}, onData(): void {}, onClose(): void {}, close(): void {} };
}

describe("sypi-mcp rpc codec", () => {
  it("encodes a message as a single newline-terminated frame", () => {
    const frame = encodeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: { note: "a\nb" },
    });
    expect(frame.endsWith("\n")).toBe(true);
    // The embedded newline in the param value must be escaped, not literal.
    expect(frame.slice(0, -1).includes("\n")).toBe(false);
  });

  it("round-trips a framed message across arbitrary chunk boundaries", () => {
    const original: JsonRpcMessage = {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "hi\nthere" } },
    };
    const frame = encodeMessage(original);
    const decoder = new MessageDecoder();
    const decoded: JsonRpcMessage[] = [];
    for (const char of frame) decoded.push(...decoder.push(char)); // one char at a time
    expect(decoded).toEqual([original]);
  });

  it("decodes several messages from one chunk and skips non-JSON noise", () => {
    const a = encodeMessage({ jsonrpc: "2.0", id: 1, method: "a" });
    const b = encodeMessage({ jsonrpc: "2.0", id: 2, method: "b" });
    const decoder = new MessageDecoder();
    const decoded = decoder.push(`server log line\n${a}${b}`);
    expect(decoded.map((m) => ("method" in m ? m.method : undefined))).toEqual(["a", "b"]);
  });
});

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

  it("rejects with an McpError when the server returns a JSON-RPC error", async () => {
    const client = new McpClient(makeFakeServer(), { timeoutMs: 1000 });
    await client.initialize();
    await expect(client.callTool("boom", {})).rejects.toThrow("tool blew up");
  });

  it("rejects an unsupported protocol version before initialized notification", async () => {
    const decoder = new MessageDecoder();
    let onData: ((chunk: string) => void) | undefined;
    let closed = false;
    const methods: string[] = [];
    const transport: McpTransport = {
      send(frame: string): void {
        const message = decoder.push(frame)[0];
        if (message === undefined) return;
        if ("method" in message && typeof message.method === "string") methods.push(message.method);
        if (!("id" in message) || typeof message.id !== "number") return;
        onData?.(
          encodeMessage({
            jsonrpc: "2.0",
            id: message.id,
            result: { protocolVersion: "2099-01-01" },
          }),
        );
      },
      onData(listener): void {
        onData = listener;
      },
      onClose(): void {},
      close(): void {
        closed = true;
      },
    };
    const client = new McpClient(transport, { timeoutMs: 1000 });
    await expect(client.initialize()).rejects.toThrow(
      `unsupported protocol version "2099-01-01" (client supports "${PROTOCOL_VERSION}")`,
    );
    expect(methods).toEqual(["initialize"]);
    expect(closed).toBe(true);
  });
});

/**
 * Fake streamable-http MCP server: decodes each POSTed frame and answers via
 * `respond`, as plain JSON or SSE frames, optionally issuing a session id or
 * failing every request with a fixed HTTP status.
 */
function makeHttpFetch(options?: { sse?: boolean; sessionId?: string; failWith?: number }): {
  fetchImpl: typeof fetch;
  requests: Array<{ headers: Record<string, string>; body: string }>;
} {
  const requests: Array<{ headers: Record<string, string>; body: string }> = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    requests.push({ headers: (init?.headers as Record<string, string> | undefined) ?? {}, body });
    if (options?.failWith !== undefined) return new Response("nope", { status: options.failWith });
    const message = JSON.parse(body) as JsonRpcMessage;
    const reply = respond(message);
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
  return { fetchImpl, requests };
}

const HTTP_URL = "https://mcp.example.com/v1/mcp";

describe("sypi-mcp streamable-http transport", () => {
  it("handshakes, lists, and calls over HTTP POST with JSON replies", async () => {
    const { fetchImpl, requests } = makeHttpFetch();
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
    expect(requests[0]?.headers["Authorization"]).toBe("Bearer tok-1");
    expect(requests[0]?.headers["Content-Type"]).toBe("application/json");
    expect(requests[0]?.headers["Accept"]).toContain("application/json");
    expect(requests[0]?.headers["Accept"]).toContain("text/event-stream");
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

  it("echoes a server-issued Mcp-Session-Id on subsequent requests", async () => {
    const { fetchImpl, requests } = makeHttpFetch({ sessionId: "sess-9" });
    const client = new McpClient(createHttpTransport({ url: HTTP_URL, fetchImpl }), {
      timeoutMs: 1000,
    });
    await client.initialize();
    await client.listTools();
    expect(requests[0]?.headers["Mcp-Session-Id"]).toBeUndefined();
    expect(requests[1]?.headers["Mcp-Session-Id"]).toBe("sess-9");
    expect(requests[2]?.headers["Mcp-Session-Id"]).toBe("sess-9");
  });

  it("reads the bearer fresh per request, so a rotated token is picked up", async () => {
    let token = "tok-1";
    const { fetchImpl, requests } = makeHttpFetch();
    const client = new McpClient(
      createHttpTransport({ url: HTTP_URL, fetchImpl, getToken: () => token }),
      { timeoutMs: 1000 },
    );
    await client.initialize();
    token = "tok-2";
    await client.listTools();
    expect(requests[0]?.headers["Authorization"]).toBe("Bearer tok-1");
    expect(requests[2]?.headers["Authorization"]).toBe("Bearer tok-2");
  });

  it("rejects the pending request with the HTTP status on failure", async () => {
    const { fetchImpl } = makeHttpFetch({ failWith: 401 });
    const client = new McpClient(createHttpTransport({ url: HTTP_URL, fetchImpl }), {
      timeoutMs: 1000,
    });
    await expect(client.initialize()).rejects.toThrow("MCP HTTP 401");
  });

  it("parseSseData joins multi-line data fields and ignores non-data lines", () => {
    const events = parseSseData(
      ': ping\nevent: message\ndata: {"a":\ndata: 1}\nid: 3\n\ndata: last',
    );
    expect(events).toEqual(['{"a":\n1}', "last"]);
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
    expect(message).toContain("sypi/profiles/personal.json");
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
    expect(message).toContain('mcp — profile "personal":');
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

  it("shows a how-to-add hint when no servers are configured", async () => {
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    h.mode = "cli";
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain('no servers configured in profile "personal"');
    expect(message).toContain("add a server from the /mcp board (press a)");
    expect(message).toContain("sypi/profiles/personal.json");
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
    expect(message).toContain('jira: gated — active profile "personal" not in [work]');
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

  it("forwards a stdio server's declared env to its spawn config but never http headers", () => {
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
      { transport: "http", name: "remote", url: "https://host/mcp" },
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
    // crashes the whole test run; the fix swallows it as a disconnect.
    const transport = spawnStdioTransport({
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(0), 150);"],
    });
    const disconnected = new Promise<void>((resolve) => {
      transport.onClose(resolve);
    });
    const frame = `${"x".repeat(64 * 1024)}\n`;
    const pump = setInterval(() => {
      transport.send(frame);
    }, 15);
    // The swallowed EPIPE surfaces as onClose; if this resolves, the host survived.
    await expect(disconnected).resolves.toBeUndefined();
    clearInterval(pump);
    transport.close();
  });

  it("writing after the transport is closed does not throw uncaught", () => {
    const transport = spawnStdioTransport({ command: process.execPath, args: ["-e", ""] });
    transport.close(); // kill the child; its stdin is no longer writable
    expect(() => transport.send('{"jsonrpc":"2.0","method":"ping"}\n')).not.toThrow();
    transport.close(); // idempotent
  });
});

// ── stdio child env scoping (host secrets stay with the host) ─────────

describe("sypi-mcp resolveSpawnEnv", () => {
  const SECRET = "SYPI_MCP_TEST_SECRET";

  beforeEach(() => {
    process.env[SECRET] = "do-not-leak";
    return () => {
      delete process.env[SECRET];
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
        if (value === undefined) delete process.env[name];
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
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("a spawned child sees the scoped env, not the host secrets", async () => {
    const transport = spawnStdioTransport({
      command: process.execPath,
      args: ["-e", "process.stdout.write(JSON.stringify(process.env));"],
    });
    let output = "";
    transport.onData((chunk) => {
      output += chunk;
    });
    await new Promise<void>((resolve) => {
      transport.onClose(resolve);
    });
    const childEnv = JSON.parse(output) as Record<string, string>;
    expect(childEnv[SECRET]).toBeUndefined();
    expect(childEnv["PATH"]).toBe(process.env["PATH"]);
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
function typedServer(opts: { outputSchema: unknown; structuredContent: unknown }): McpTransport {
  const decoder = new MessageDecoder();
  let dataListener: ((chunk: string) => void) | undefined;
  return {
    send(frame: string): void {
      for (const message of decoder.push(frame)) {
        if (!("id" in message) || typeof message.id !== "number" || !("method" in message))
          continue;
        const id = message.id;
        let reply: JsonRpcResponse | undefined;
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
              structuredContent: opts.structuredContent,
              isError: false,
            },
          };
        }
        if (reply !== undefined && dataListener !== undefined) dataListener(encodeMessage(reply));
      }
    },
    onData(listener: (chunk: string) => void): void {
      dataListener = listener;
    },
    onClose(): void {},
    close(): void {},
  };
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
});

// ── RFC 8707 audience binding (confused-deputy) ───────────────────────

/** A fake HTTP MCP server that 401s unless the exact bearer is presented. */
function makeAuthedHttpFetch(acceptToken: string): {
  fetchImpl: typeof fetch;
  requests: Array<{ headers: Record<string, string>; body: string }>;
} {
  const requests: Array<{ headers: Record<string, string>; body: string }> = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const headers = (init?.headers as Record<string, string> | undefined) ?? {};
    const body = typeof init?.body === "string" ? init.body : "";
    requests.push({ headers, body });
    if (headers["Authorization"] !== `Bearer ${acceptToken}`) {
      return new Response("unauthorized", { status: 401 });
    }
    const reply = respond(JSON.parse(body) as JsonRpcMessage);
    if (reply === undefined) return new Response(null, { status: 202 });
    return new Response(JSON.stringify(reply), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, requests };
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
    expect(serverA.requests[0]?.headers["Authorization"]).toBe("Bearer tok-a");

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
    expect(serverB.requests[0]?.headers["Authorization"]).toBeUndefined(); // withheld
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
    await expect(cB.initialize()).rejects.toThrow("MCP HTTP 401");
  });
});
