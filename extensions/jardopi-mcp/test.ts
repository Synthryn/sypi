import { beforeEach, describe, expect, it } from "vitest";
import { writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { createHttpTransport, McpClient, parseSseData } from "./client.ts";
import type { McpTransport, SpawnConfig } from "./client.ts";
import { activate, classifyServers } from "./index.ts";
import { encodeMessage, MessageDecoder } from "./rpc.ts";
import type { JsonRpcMessage, JsonRpcResponse } from "./rpc.ts";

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
        capabilities: { tools: {} },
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

describe("jardopi-mcp rpc codec", () => {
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

describe("jardopi-mcp McpClient", () => {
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

describe("jardopi-mcp streamable-http transport", () => {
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

describe("jardopi-mcp extension", () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it("surfaces an enabled server's tools namespaced and callable", async () => {
    writeProfile({ name: "personal", mcp: { stub: { command: "node", args: ["server.js"] } } });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual(["stub__echo"]);
    expect(fake.spawns[0]).toEqual({ command: "node", args: ["server.js"], env: undefined });

    const result = await h.callTool("stub__echo", { text: "world" });
    expect(result.isError).toBe(false);
    expect(result.content[0]?.text).toBe("echo: world");
  });

  it("surfaces nothing when the server is disabled in the profile", async () => {
    writeProfile({
      name: "personal",
      mcp: { stub: { command: "node", args: ["server.js"], enabled: false } },
    });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual([]);
    expect(fake.spawns).toEqual([]);
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("inactive (1):");
    expect(message).toContain('stub: disabled ("enabled": false)');
    expect(message).toContain("jardopi/profiles/personal.json");
  });

  it("surfaces nothing when the active profile has no mcp servers", async () => {
    writeProfile({ name: "personal" });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual([]);
  });

  it("gates a server by its profiles allowlist (jira = work only)", async () => {
    writeProfile({
      name: "personal",
      mcp: { jira: { command: "jira-mcp", args: [], profiles: ["work"] } },
    });
    const fake = makeFakeSpawn();
    activate(h.pi, { spawn: fake.spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual([]);
    expect(fake.spawns).toEqual([]);
  });

  it("lists active connections and tool counts via /mcp", async () => {
    writeProfile({ name: "personal", mcp: { stub: { command: "node", args: [] } } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain('mcp — profile "personal":');
    expect(message).toContain("active (1):");
    expect(message).toContain("stub: 1 tool(s)");
  });

  it("skips a server that fails to start without crashing the extension", async () => {
    writeProfile({ name: "personal", mcp: { broken: { command: "nope", args: [] } } });
    activate(h.pi, { spawn: failingSpawn, timeoutMs: 1000 });
    await startSession(h);

    expect([...h.tools.keys()]).toEqual([]);
    const warning = h.notifications.at(-1);
    expect(warning?.level).toBe("warning");
    expect(warning?.message).toContain("broken");
  });

  it("shows a how-to-add hint when no servers are configured", async () => {
    writeProfile({ name: "personal" });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain('no servers configured in profile "personal"');
    expect(message).toContain('"my-server": { "command": "npx"');
    expect(message).toContain("jardopi/profiles/personal.json");
  });

  it("surfaces a profile-gated server as inactive with its allowlist", async () => {
    writeProfile({
      name: "personal",
      mcp: { jira: { command: "jira-mcp", args: [], profiles: ["work"] } },
    });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect([...h.tools.keys()]).toEqual([]);
    expect(message).toContain("inactive (1):");
    expect(message).toContain('jira: gated — active profile "personal" not in [work]');
  });

  it("surfaces a server with no command as malformed", async () => {
    writeProfile({ name: "personal", mcp: { oops: { args: [] } } });
    activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
    await startSession(h);
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect([...h.tools.keys()]).toEqual([]);
    expect(message).toContain("inactive (1):");
    expect(message).toContain('oops: ignored — missing or empty "command"');
  });

  it("surfaces a failed-to-start server with its error via /mcp", async () => {
    writeProfile({ name: "personal", mcp: { broken: { command: "nope", args: [] } } });
    activate(h.pi, { spawn: failingSpawn, timeoutMs: 1000 });
    await startSession(h);
    await h.runCommand("mcp");
    const message = h.notifications.at(-1)?.message ?? "";
    expect(message).toContain("failed to start (1):");
    expect(message).toContain("broken: spawn nope ENOENT");
  });

  it("distinguishes active, inactive, and failed servers in one report", async () => {
    writeProfile({
      name: "personal",
      mcp: {
        stub: { command: "node", args: [] },
        off: { command: "node", args: [], enabled: false },
        jira: { command: "jira-mcp", args: [], profiles: ["work"] },
        broken: { command: "nope", args: [] },
      },
    });
    // Only "broken" fails to spawn; the rest hand back a working fake server.
    const spawn = (config: SpawnConfig): McpTransport => {
      if (config.command === "nope") throw new Error("spawn nope ENOENT");
      return makeFakeServer();
    };
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);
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
    writeProfile({ name: "personal", mcp: { stub: { command: "node", args: [] } } });
    await expect(
      (async () => {
        activate(h.pi, { spawn: makeFakeSpawn().spawn, timeoutMs: 1000 });
        await startSession(h);
      })(),
    ).resolves.toBeUndefined();
  });
});

describe("jardopi-mcp classifyServers", () => {
  it("splits active from inactive and tags each skip reason", () => {
    const { active, inactive } = classifyServers(
      {
        name: "personal",
        mcp: {
          good: { command: "node", args: [] },
          off: { command: "node", enabled: false },
          gated: { command: "node", profiles: ["work"] },
          nocmd: { args: [] },
          notobj: "nope",
        },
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
    const { active, inactive } = classifyServers({ name: "personal" }, "personal");
    expect(active).toEqual([]);
    expect(inactive).toEqual([]);
  });
});
