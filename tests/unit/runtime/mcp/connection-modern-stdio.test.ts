import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import type { McpClientHandlers } from "../../../../packages/runtime/src/mcp/client-requests.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

// A newline-framed peer. "modern" speaks 2026-07-28; "slow" does too, late; "old" answers only
// `initialize`; "silent" is an old server that ignores the probe; "exits" is an old server that
// dies on a method it does not know.
const PEER = `
const fs = require("node:fs");
const [mode, log] = process.argv.slice(2);
const version = "2026-07-28";
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
const tools = [{ name: "ask", description: "Ask", inputSchema: { type: "object", properties: {} } }];
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf("\\n")) >= 0; ) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    fs.appendFileSync(log, JSON.stringify(message) + "\\n");
    const { id, method, params } = message;
    if (id === undefined) continue;
    if (mode === "silent" && method === "server/discover") continue;
    if (mode !== "modern" && mode !== "slow") {
      if (method === "initialize")
        send({ id, result: { protocolVersion: "2025-11-25", serverInfo: { name: "o", version: "1" }, capabilities: { tools: {} } } });
      else if (method === "tools/list") send({ id, result: { tools } });
      else if (mode === "exits") process.exit(1);
      else send({ id, error: { code: -32601, message: "Method not found" } });
    } else if (method === "server/discover")
      setTimeout(() => send({ id, result: { resultType: "complete", supportedVersions: [version], capabilities: { tools: {} } } }), mode === "slow" ? 1_400 : 0);
    else if (method === "tools/list")
      send({ id, result: { resultType: "complete", tools, ttlMs: 0, cacheScope: "private" } });
    else if (method === "tools/call" && !params.inputResponses)
      send({ id, result: { resultType: "input_required", requestState: "s1", inputRequests: {
        folders: { method: "roots/list" },
        name: { method: "elicitation/create", params: { mode: "form", message: "Name?", requestedSchema: { type: "object", properties: { name: { type: "string" } } } } },
      } } });
    else if (method === "tools/call")
      send({ id, result: { resultType: "complete", content: [{ type: "text", text: "done" }] } });
    else send({ id, error: { code: -32601, message: "Method not found" } });
  }
});
`;

async function connect(
  mode: "modern" | "slow" | "old" | "silent" | "exits",
  client?: McpClientHandlers,
  options: { connectMs?: number; protocolVersion?: "2026-07-28" } = {},
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-modern-stdio-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const peer = join(root, "peer.cjs");
  const log = join(root, "log");
  writeFileSync(peer, PEER);
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  const target = { scope: "profile", workspaceIdentity: workspace, profileId: "p" } as const;
  settings.set(target, settings.read().revision, {
    id: "s",
    name: "S",
    enabled: true,
    transport: {
      kind: "stdio",
      command: realpathSync(process.execPath),
      argv: [peer, mode, log],
      ...(options.protocolVersion ? { protocolVersion: options.protocolVersion } : {}),
    },
  });
  const starts: { start: object; retry: boolean }[] = [];
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    ...(client ? { client: () => client } : {}),
    ...(options.connectMs
      ? { budget: () => ({ connectMs: options.connectMs ?? 0, sessionMs: 60_000 }) }
      : {}),
    launch: async ({ server, signal, onStdout, start, retry }) => {
      starts.push({ start, retry: retry === true });
      const session = startOwnedSession({
        executable: server.transport.command,
        argv: server.transport.argv,
        cwd: workspace,
        env: {},
        signal,
        deadlineMs: 60_000,
        maxStdoutBytes: 65_536,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 65_536,
        onStdout,
      });
      const settled = (async () =>
        (await session.completed).status === "exited"
          ? ("completed" as const)
          : ("unknown" as const))();
      return { session, settled };
    },
  });
  await runtime.connect("p", "s", new AbortController().signal);
  return {
    runtime,
    starts,
    launches: () => starts.length,
    messages: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> }),
    async close() {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const handlers = (answers: Record<string, unknown>): McpClientHandlers => ({
  capabilities: { roots: {}, elicitation: {} },
  handle: (method) =>
    Promise.resolve(method in answers ? { result: answers[method] as never } : undefined),
  sharesRoots: () => true,
});

async function call(f: Awaited<ReturnType<typeof connect>>) {
  const tool = f.runtime.select({ profileId: "p" } as never, f.runtime.references("p"))[0];
  if (!tool) throw new Error("no tool");
  return tool.catalogue.invokeTool({
    entry: tool.entry,
    arguments: {},
    authorizeInvocation: () => true,
  });
}

it("speaks 2026-07-28 over stdio and answers input_required for roots and a form", async () => {
  const answers = {
    "roots/list": { roots: [] },
    "elicitation/create": { action: "accept", content: { name: "Ada" } },
  };
  const f = await connect("modern", handlers(answers));
  try {
    expect(await call(f)).toMatchObject({ status: "completed" });
    const sent = f.messages();
    expect(sent.map((message) => message.method)).toEqual([
      "server/discover",
      "tools/list",
      "tools/call",
      "tools/call",
    ]);
    expect(sent[3]?.params).toMatchObject({
      requestState: "s1",
      inputResponses: { folders: answers["roots/list"], name: answers["elicitation/create"] },
    });
    expect(f.launches()).toBe(1);
  } finally {
    await f.close();
  }
});

it("ends an input_required call that asks for something the client was not given", async () => {
  const f = await connect("modern", handlers({ "roots/list": { roots: [] } }));
  try {
    expect(await call(f)).toEqual({ status: "denied" });
    expect(f.messages().filter((message) => message.method === "tools/call")).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it.each([
  ["old", 1],
  ["exits", 2],
] as const)("falls back to initialize for an %s stdio server", async (mode, launches) => {
  const f = await connect(mode);
  try {
    expect(f.runtime.status("p")).toMatchObject([{ status: "connected", tools: 1 }]);
    expect(f.messages().map((message) => message.method)).toContain("initialize");
    expect(f.launches()).toBe(launches);
  } finally {
    await f.close();
  }
});

it("marks only the relaunch after an exit on the probe as the same start", async () => {
  const f = await connect("exits");
  try {
    expect(f.starts.map((launch) => launch.retry)).toEqual([false, true]);
    expect(f.starts[1]?.start).toBe(f.starts[0]?.start);
  } finally {
    await f.close();
  }
});

it.each([undefined, "2026-07-28"] as const)(
  "does not take a slow-starting 2026 server marked %s for an older one",
  async (protocolVersion) => {
    const f = await connect("slow", undefined, {
      connectMs: 2_000,
      ...(protocolVersion ? { protocolVersion } : {}),
    });
    try {
      expect(f.runtime.status("p")).toMatchObject([
        { status: "connected", protocolVersion: "2026-07-28" },
      ]);
      expect(f.messages().map((message) => message.method)).not.toContain("initialize");
    } finally {
      await f.close();
    }
  },
);

it("sends nothing but `initialize` after a probe an older server ignores", async () => {
  const f = await connect("silent", undefined, { connectMs: 1_000 });
  try {
    expect(f.messages().map((message) => message.method)).toEqual([
      "server/discover",
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
    expect(f.launches()).toBe(1);
  } finally {
    await f.close();
  }
});
