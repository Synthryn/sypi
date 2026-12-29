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

// A newline-framed peer. "modern" speaks only 2026-07-28; "both" speaks it and `initialize`;
// "old" answers only `initialize`; "fragile" is an old server that dies on any request before
// `initialize`, as Python `mcp` 1.6 does. "slow" and "progress" are modern with a call that takes
// a while; "many" lists 200 tools; "greedy" never stops asking for input.
const PEER = `
const fs = require("node:fs");
const [mode, log] = process.argv.slice(2);
const version = "2026-07-28";
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
const tools = Array.from({ length: mode === "many" ? 200 : 1 }, (_, index) => ({ name: index ? "ask" + index : "ask", description: "Ask", inputSchema: { type: "object", properties: {} } }));
const older = mode === "old" || mode === "both" || mode === "fragile";
const modern = !older || mode === "both";
const done = { resultType: "complete", content: [{ type: "text", text: "done" }] };
let buffer = "";
let initialized = false;
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf("\\n")) >= 0; ) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    fs.appendFileSync(log, JSON.stringify(message) + "\\n");
    const { id, method, params } = message;
    if (mode === "fragile" && !initialized && method !== "initialize") process.exit(1);
    if (id === undefined) continue;
    if (method === "initialize" && older) {
      initialized = true;
      send({ id, result: { protocolVersion: "2025-11-25", serverInfo: { name: "o", version: "1" }, capabilities: { tools: {} } } });
    } else if (method === "server/discover" && modern)
      send({ id, result: { resultType: "complete", supportedVersions: [version], capabilities: { tools: {} } } });
    else if (method === "tools/list")
      send({ id, result: initialized ? { tools } : { resultType: "complete", tools, ttlMs: 0, cacheScope: "private" } });
    else if (method === "tools/call" && mode === "slow") setTimeout(() => send({ id, result: done }), 1_400);
    else if (method === "tools/call" && mode === "progress") {
      const progressToken = params._meta.progressToken;
      let sent = 0;
      const timer = setInterval(() => {
        if (++sent < 4) return send({ method: "notifications/progress", params: { progressToken, progress: sent } });
        clearInterval(timer);
        send({ id, result: done });
      }, 400);
    } else if (method === "tools/call" && (!params.inputResponses || mode === "greedy"))
      send({ id, result: { resultType: "input_required", requestState: "s1", inputRequests: {
        folders: { method: "roots/list" },
        name: { method: "elicitation/create", params: { mode: "form", message: "Name?", requestedSchema: { type: "object", properties: { name: { type: "string" } } } } },
      } } });
    else if (method === "tools/call") send({ id, result: done });
    else send({ id, error: { code: -32601, message: "Method not found" } });
  }
});
`;

type Mode = "modern" | "both" | "old" | "fragile" | "slow" | "progress" | "many" | "greedy";

async function connect(
  mode: Mode,
  client?: McpClientHandlers,
  options: {
    connectMs?: number;
    timeoutSeconds?: number;
    protocolVersion?: "2026-07-28";
  } = {},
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
    ...(options.timeoutSeconds ? { timeoutSeconds: options.timeoutSeconds } : {}),
    transport: {
      kind: "stdio",
      command: realpathSync(process.execPath),
      argv: [peer, mode, log],
      ...(options.protocolVersion ? { protocolVersion: options.protocolVersion } : {}),
    },
  });
  let launches = 0;
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    ...(client ? { client: () => client } : {}),
    ...(options.connectMs
      ? { budget: () => ({ connectMs: options.connectMs ?? 0, sessionMs: 60_000 }) }
      : {}),
    launch: async ({ server, signal, onStdout }) => {
      launches++;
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
    launches: () => launches,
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

const answers = {
  "roots/list": { roots: [] },
  "elicitation/create": { action: "accept", content: { name: "Ada" } },
};
const methods = (f: Awaited<ReturnType<typeof connect>>) =>
  f.messages().map((message) => message.method);
const abandoned = (reason: string) => ({
  status: "completed",
  value: { isError: true, content: [{ type: "text", text: expect.stringContaining(reason) }] },
});

it("speaks 2026-07-28 to a server that refuses `initialize`, on the same process", async () => {
  const f = await connect("modern", handlers(answers));
  try {
    expect(await call(f)).toMatchObject({ status: "completed", value: { resultType: "complete" } });
    expect(methods(f)).toEqual([
      "initialize",
      "server/discover",
      "tools/list",
      "tools/call",
      "tools/call",
    ]);
    expect(f.messages()[4]?.params).toMatchObject({
      requestState: "s1",
      inputResponses: { folders: answers["roots/list"], name: answers["elicitation/create"] },
    });
    expect(f.launches()).toBe(1);
  } finally {
    await f.close();
  }
});

it.each(["old", "both", "fragile"] as const)(
  "keeps an unmarked %s server on `initialize`",
  async (mode) => {
    const f = await connect(mode);
    try {
      expect(f.runtime.status("p")).toMatchObject([
        { status: "connected", tools: 1, protocolVersion: "2025-11-25" },
      ]);
      expect(methods(f)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
      expect(f.launches()).toBe(1);
    } finally {
      await f.close();
    }
  },
);

it("says a call was not finished when it asks for something the client was not given", async () => {
  const f = await connect("modern", handlers({ "roots/list": { roots: [] } }), {
    protocolVersion: "2026-07-28",
  });
  try {
    expect(await call(f)).toEqual(abandoned("elicitation/create is not offered"));
    expect(methods(f).filter((method) => method === "tools/call")).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("gives up on a call that asks for input a fifth time", async () => {
  const f = await connect("greedy", handlers(answers), { protocolVersion: "2026-07-28" });
  try {
    expect(await call(f)).toEqual(abandoned("more than 4 times"));
    expect(methods(f).filter((method) => method === "tools/call")).toHaveLength(5);
  } finally {
    await f.close();
  }
});

it.each([
  ["slow", { connectMs: 1_000 }],
  ["progress", { timeoutSeconds: 1 }],
] as const)("does not end a %s 2026 call at the connect limit", async (mode, options) => {
  const f = await connect(mode, undefined, { ...options, protocolVersion: "2026-07-28" });
  try {
    expect(await call(f)).toMatchObject({ status: "completed" });
  } finally {
    await f.close();
  }
});

it("lists more than 64 tools of a 2026 server", async () => {
  const f = await connect("many", undefined, { protocolVersion: "2026-07-28" });
  try {
    expect(f.runtime.status("p")).toMatchObject([{ status: "connected", tools: 200 }]);
  } finally {
    await f.close();
  }
});
