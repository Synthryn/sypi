import { realpathSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import process from "node:process";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_CONTROL_FRAME_BYTES } from "../../../../packages/protocol/src/session-contract.ts";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import type { CurrentMcpTransport } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";
import { openMcpStdioTransport } from "../../../../packages/runtime/src/mcp/stdio-transport.ts";
import { createStatelessHttpTransport } from "../../../../packages/runtime/src/mcp/streamable-http-transport.ts";
import {
  CurrentMcpCatalogue,
  type CurrentMcpCatalogueScope,
} from "../../../../packages/runtime/src/mcp/tool-catalogue.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

interface Message {
  readonly id?: string | number;
  readonly method?: string;
}
interface Seen extends Message {
  readonly verb: string;
  readonly headers: IncomingHttpHeaders;
}

const tool = (name: string) => ({ name, inputSchema: { type: "object" } });
const listChanged = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };
const initialized = (protocolVersion = "2025-11-25") => ({
  protocolVersion,
  serverInfo: { name: "scripted", version: "1" },
  capabilities: { tools: { listChanged: true } },
});
const text = (value: string) => ({ content: [{ type: "text", text: value }] });

/** A scripted MCP server on loopback; `script` returns the frames of one SSE reply. */
async function httpServer(
  script: (message: Message, reply: (result: object) => object) => object[],
  options: { session?: () => string; version?: string } = {},
) {
  const seen: Seen[] = [];
  const server = createServer((request, response: ServerResponse) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const message = (body ? JSON.parse(body) : {}) as Message;
      seen.push({ ...message, verb: request.method ?? "", headers: request.headers });
      const session = options.session?.();
      // The notification stream stays open and quiet.
      if (request.method === "GET")
        return response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
      if (request.method !== "POST") return response.writeHead(204).end();
      if (session && message.method !== "initialize") {
        if (request.headers["mcp-session-id"] !== session) return response.writeHead(404).end();
      }
      if (message.id === undefined) return response.writeHead(202).end();
      const reply = (result: object) => ({ jsonrpc: "2.0", id: message.id, result });
      const frames =
        message.method === "initialize"
          ? [reply(initialized(options.version))]
          : script(message, reply);
      response.writeHead(200, {
        "content-type": "text/event-stream",
        ...(session && message.method === "initialize" ? { "mcp-session-id": session } : {}),
      });
      return response.end(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("no server address");
  const endpoint = `http://127.0.0.1:${address.port}/mcp`;
  return {
    seen,
    createTransport: (signal: AbortSignal) =>
      createStatelessHttpTransport({
        protocolVersion: "2025-11-25",
        endpoint,
        fetch: globalThis.fetch,
        signal,
        isCurrentAuthority: () => true,
        limits: {
          maxResponseBytes: 1_000_000,
          maxSseEventBytes: 1_000_000,
          maxSseLineBytes: 500_000,
          maxQueuedFrames: 16,
          maxQueuedBytes: 2_000_000,
          maxReceivedFrames: 128,
          maxReceivedBytes: 2_000_000,
          maxActiveRequests: 8,
          maxLifetimeMs: 60_000,
        },
      }),
  };
}

async function connect(
  createTransport: (signal: AbortSignal) => CurrentMcpTransport,
  extra: Partial<CurrentMcpCatalogueScope> = {},
) {
  const catalogue = new CurrentMcpCatalogue("tools");
  cleanups.push(() => void catalogue.disable());
  await catalogue.enable({
    source: "source",
    context: "context",
    account: "account",
    version: "1",
    generation: "1",
    enabled: true,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    createTransport,
    ...extra,
  });
  return catalogue;
}

const names = (catalogue: CurrentMcpCatalogue<"tools">) =>
  catalogue.entries?.map(({ provenance }) => ("name" in provenance ? provenance.name : ""));

async function call(catalogue: CurrentMcpCatalogue<"tools">) {
  const entry = catalogue.entries?.[0];
  if (!entry) throw new Error("no tool to call");
  return catalogue.invokeTool({
    entry,
    arguments: {},
    toolCallId: "call",
    authorizeInvocation: () => true,
  });
}

it("keeps an HTTP session, renews a forgotten one without repeating the call, and ends it", async () => {
  let session = "secret-session-1";
  const server = await httpServer(
    (message, reply) =>
      message.method === "tools/list" ? [reply({ tools: [tool("echo")] })] : [reply(text("ran"))],
    { session: () => session },
  );
  const catalogue = await connect(server.createTransport);
  expect((await call(catalogue)).status).toBe("completed");

  session = "secret-session-2";
  const expired = await call(catalogue);
  expect(expired).toMatchObject({ status: "completed", value: { isError: true } });
  expect(JSON.stringify(expired)).not.toContain("secret-session");
  // The 404 attempt only: the call is not sent again in the new session.
  expect(server.seen.filter(({ method }) => method === "tools/call")).toHaveLength(2);
  await vi.waitFor(async () => expect(await call(catalogue)).toMatchObject({ value: text("ran") }));

  expect(catalogue.disable()).toBeUndefined();
  await vi.waitFor(() =>
    expect(server.seen.at(-1)).toMatchObject({
      verb: "DELETE",
      headers: { "mcp-session-id": "secret-session-2" },
    }),
  );
});

it("lists again when the list changes during the listing, but only a few times", async () => {
  let changes = 2;
  const server = await httpServer((_message, reply) => [
    ...(changes-- > 0 ? [listChanged] : []),
    reply({ tools: [tool("echo")] }),
  ]);
  expect(names(await connect(server.createTransport))).toEqual(["echo"]);

  changes = 100;
  const before = server.seen.filter(({ method }) => method === "tools/list").length;
  await expect(connect(server.createTransport)).rejects.toThrow("list changed");
  expect(server.seen.filter(({ method }) => method === "tools/list").length - before).toBe(4);
});

it("keeps the old tools until a changed list is in", async () => {
  let listed = "old";
  const server = await httpServer((message, reply) => {
    if (message.method === "tools/list") return [reply({ tools: [tool(listed)] })];
    listed = "new";
    return [listChanged, reply(text("ran"))];
  });
  const catalogue = await connect(server.createTransport);
  expect((await call(catalogue)).status).toBe("completed");
  expect(names(catalogue)).toEqual(["old"]);
  // The old entry is listed but must not run: the server changed it.
  expect((await call(catalogue)).status).toBe("denied");
  await vi.waitFor(() => expect(names(catalogue)).toEqual(["new"]));
});

it("speaks the older revision a server counter-offers", async () => {
  const server = await httpServer((_message, reply) => [reply({ tools: [tool("echo")] })], {
    version: "2025-03-26",
  });
  expect(names(await connect(server.createTransport))).toEqual(["echo"]);
  expect(server.seen.at(-1)?.headers["mcp-protocol-version"]).toBe("2025-03-26");
});

it("hands a JSON-RPC error to the model as a failed result", async () => {
  const server = await httpServer((message, reply) =>
    message.method === "tools/list"
      ? [reply({ tools: [tool("echo")] })]
      : [{ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: "bad argument" } }],
  );
  expect(await call(await connect(server.createTransport))).toEqual({
    status: "completed",
    value: { isError: true, content: [{ type: "text", text: "MCP error -32602: bad argument" }] },
  });
});

/** A child-process server; `onCall` is the body run for each `tools/call`, with `id` and `token`. */
function stdioServer(onCall: string, banner = "") {
  const script = `
    const out = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\\n");
    const seen = [];
    let calls = 0;
    ${banner}
    require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      seen.push(method);
      const reply = (result) => out({ id, result });
      if (method === "initialize") reply(${JSON.stringify(initialized())});
      else if (method === "tools/list") reply({ tools: [${JSON.stringify(tool("echo"))}] });
      else if (method === "tools/call") {
        const token = params._meta?.progressToken;
        calls++;
        ${onCall}
      }
    });`;
  return (signal: AbortSignal) => {
    const transport = openMcpStdioTransport({
      launch: async (onStdout, launchSignal) =>
        startOwnedSession({
          executable: realpathSync(process.execPath),
          argv: ["-e", script],
          cwd: realpathSync(tmpdir()),
          env: {},
          signal: AbortSignal.any([signal, launchSignal]),
          deadlineMs: 60_000,
          maxStdoutBytes: 64 * MAX_CONTROL_FRAME_BYTES,
          maxStderrBytes: 4096,
          maxPendingStdinBytes: 65_536,
          onStdout,
        }),
    });
    cleanups.push(async () => {
      transport.close();
      await transport.completed.catch(() => {});
    });
    return transport;
  };
}

it("stays connected through banner lines and a flood of log notices", async () => {
  const catalogue = await connect(
    stdioServer(
      `for (let i = 0; i < 1000; i++) out({ method: "notifications/message", params: { level: "info", data: i } });
       process.stdout.write("warning: not JSON\\n");
       reply(${JSON.stringify(text("ran"))});`,
      `process.stdout.write("Scripted server starting\\n");`,
    ),
  );
  expect(await call(catalogue)).toMatchObject({ status: "completed", value: text("ran") });
  expect(await call(catalogue)).toMatchObject({ status: "completed", value: text("ran") });
});

it("fails only the call whose result is oversized", async () => {
  const catalogue = await connect(
    stdioServer(
      `reply({ content: [{ type: "text", text: calls === 1 ? "x".repeat(${MAX_CONTROL_FRAME_BYTES + 1}) : "ran" }] });`,
    ),
  );
  expect(await call(catalogue)).toMatchObject({ status: "completed", value: { isError: true } });
  expect(await call(catalogue)).toMatchObject({ status: "completed", value: text("ran") });
});

it("lets progress extend a call past its own limit", async () => {
  const catalogue = await connect(
    stdioServer(
      `let step = 0;
       const timer = setInterval(() => {
         if (++step < 8) return out({ method: "notifications/progress", params: { progressToken: token, progress: step } });
         clearInterval(timer);
         reply(token ? ${JSON.stringify(text("ran"))} : ${JSON.stringify(text("no progress token"))});
       }, 100);`,
    ),
    { callTimeoutMs: 400 },
  );
  expect(await call(catalogue)).toMatchObject({ status: "completed", value: text("ran") });
});

it("tells the server to cancel a call that ran out of time", async () => {
  const sent: string[] = [];
  const spawn = stdioServer("");
  const catalogue = await connect(
    (signal) => {
      const transport = spawn(signal);
      return {
        ...transport,
        send: (frame) => {
          sent.push(Buffer.from(frame).toString());
          return transport.send(frame);
        },
      };
    },
    { callTimeoutMs: 200 },
  );
  expect((await call(catalogue)).status).toBe("unknown");
  expect(sent.at(-1)).toContain("notifications/cancelled");
});
