import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectListTheme } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { writeProfile } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import type { McpBoardAction } from "./board.ts";
import { createMcpBoard, statusColor, statusGlyph } from "./board.ts";
import { createHttpTransport, McpClient, parseSseData, spawnStdioTransport } from "./client.ts";
import type { McpTransport, SpawnConfig } from "./client.ts";
import { activate, buildServerRows, classifyServers } from "./index.ts";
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
    h.mode = "cli";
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
    h.mode = "cli";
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
    h.mode = "cli";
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
    h.mode = "cli";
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
    h.mode = "cli";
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
    h.mode = "cli";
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

// ── T-110: /mcp board (rows, glyphs, reconnect) ─────────────────────────────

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

describe("jardopi-mcp buildServerRows (T-110)", () => {
  it("builds one row per server (active/inactive/failed), sorted by name, with full detail text", () => {
    const client = new McpClient(makeFakeServer());
    const state = {
      profileName: "personal",
      connections: [{ server: "zeta", toolCount: 3, client }],
      inactive: [{ name: "alpha", reason: { kind: "disabled" as const } }],
      failed: [{ server: "middle", error: "boom: connection refused" }],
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
});

describe("jardopi-mcp board component (T-110)", () => {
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
});

describe("jardopi-mcp /mcp board reconnect (T-110)", () => {
  it("enter reconnects a failed server; a now-succeeding transport moves it to connections", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", mcp: { flaky: { command: "flaky-cmd", args: [] } } });
    let attempt = 0;
    const spawn = (_config: SpawnConfig): McpTransport => {
      attempt += 1;
      if (attempt === 1) throw new Error("first spawn fails");
      return makeFakeServer();
    };
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual([]);

    await h.commands
      .get("mcp")
      ?.handler("", boardCtx(h, [{ kind: "reconnect", name: "flaky" }, undefined]));
    expect([...h.tools.keys()]).toEqual(["flaky__echo"]);
  });

  it("enter reconnects a connected server; a now-failing transport moves it to failed", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", mcp: { stub: { command: "node", args: [] } } });
    let attempt = 0;
    const spawn = (_config: SpawnConfig): McpTransport => {
      attempt += 1;
      if (attempt > 1) throw new Error("second spawn fails");
      return makeFakeServer();
    };
    activate(h.pi, { spawn, timeoutMs: 1000 });
    await startSession(h);
    expect([...h.tools.keys()]).toEqual(["stub__echo"]);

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

// ── T-144: a dead stdio server must never crash the host on write ────────────

describe("jardopi-mcp spawnStdioTransport (T-144)", () => {
  it("a server that dies with writes in flight degrades to a clean disconnect, not an uncaught crash", async () => {
    // The child never reads its stdin and exits shortly. The frames we keep
    // writing pile up unread, so when the child exits and its read end closes,
    // those queued writes complete with EPIPE on child.stdin. Without an 'error'
    // listener that EPIPE is unhandled and takes this whole test run down — which
    // is exactly the host crash T-144 fixes. The fix swallows it as a disconnect.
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
    await disconnected;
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
