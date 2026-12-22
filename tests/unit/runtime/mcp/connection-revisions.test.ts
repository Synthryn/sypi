import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer, request as httpsRequest } from "node:https";
import { once } from "node:events";
import { McpCredentials } from "../../../../packages/runtime/src/mcp/credentials.ts";
import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import type { McpProtocolVersion } from "../../../../packages/runtime/src/mcp/current-lifecycle.ts";

function configuredRuntime() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-era-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  const target = {
    scope: "profile" as const,
    workspaceIdentity: workspace,
    profileId: "profile-a",
  };
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (profileId) => resolveEffectiveMcpSettings(settings.read(), workspace, profileId),
    launch: async ({ server, signal, onStdout }) => {
      const session = startOwnedSession({
        executable: server.transport.command,
        argv: server.transport.argv,
        cwd: workspace,
        env: {},
        signal,
        deadlineMs: 120_000,
        maxStdoutBytes: 16384,
        maxStderrBytes: 4096,
        maxPendingStdinBytes: 16384,
        onStdout,
      });
      return {
        session,
        settled: (async () =>
          (await session.completed).status === "exited"
            ? ("completed" as const)
            : ("unknown" as const))(),
      };
    },
  });
  return {
    settings,
    target,
    runtime,
    close: async () => {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const peerFile = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
const revisions = [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
] as const satisfies readonly McpProtocolVersion[];

it.each(revisions)(
  "configured stdio revision %s negotiates without relabelling",
  async (version) => {
    const fixture = configuredRuntime();
    const execution = {
      profileId: fixture.target.profileId,
      runId: "selected",
      generation: "selected",
      configRevision: "selected",
    };
    try {
      fixture.settings.set(fixture.target, 0, {
        id: "peer",
        name: "Selected-era peer",
        enabled: true,
        transport: {
          kind: "stdio",
          command: realpathSync(process.execPath),
          argv: [peerFile, version],
          protocolVersion: version,
        },
      });
      await fixture.runtime.connect(execution.profileId, "peer", new AbortController().signal);
      const tool = fixture.runtime.select(
        execution,
        fixture.runtime.references(execution.profileId),
      )[0];
      if (!tool) throw new Error("selected peer did not list a tool");
      expect(tool.entry.provenance.version).toBe(version);
      expect(
        await tool.catalogue.invokeTool({
          entry: tool.entry,
          arguments: {},
          authorizeInvocation: () => true,
        }),
      ).toMatchObject({
        status: "completed",
        value: { content: [{ type: "text", text: version }] },
      });
      expect(fixture.runtime.status(execution.profileId)).toMatchObject([
        { protocolVersion: version, status: "connected" },
      ]);
    } finally {
      await fixture.close();
    }
  },
  6000,
);

it("configured revision mismatch refuses rather than silently downgrading", async () => {
  const fixture = configuredRuntime();
  try {
    fixture.settings.set(fixture.target, 0, {
      id: "peer",
      name: "Mismatched peer",
      enabled: true,
      transport: {
        kind: "stdio",
        command: realpathSync(process.execPath),
        argv: [peerFile, "2025-11-25"],
        protocolVersion: "2024-11-05",
      },
    });
    await expect(
      fixture.runtime.connect(fixture.target.profileId, "peer", new AbortController().signal),
    ).rejects.toThrow(Error);
    expect(fixture.runtime.references(fixture.target.profileId)).toEqual({});
    expect(fixture.runtime.status(fixture.target.profileId)).toMatchObject([
      { protocolVersion: "2024-11-05", status: "disconnected", tools: 0 },
    ]);
  } finally {
    await fixture.close();
  }
}, 6000);

it("configured legacy SSE remains on the selected anonymous loopback boundary", async () => {
  const peer = await httpRevisionFixture("2024-11-05");
  const fixture = configuredRuntime();
  const execution = {
    profileId: fixture.target.profileId,
    runId: "sse",
    generation: "sse",
    configRevision: "sse",
  };
  try {
    const definition = {
      id: "peer",
      name: "Local legacy SSE",
      enabled: true,
      transport: {
        kind: "remote" as const,
        url: peer.endpoint,
        protocolVersion: "2024-11-05" as const,
      },
    };
    fixture.settings.set(fixture.target, 0, definition);
    await fixture.runtime.connect(execution.profileId, "peer", new AbortController().signal);
    const tool = fixture.runtime.select(
      execution,
      fixture.runtime.references(execution.profileId),
    )[0];
    if (!tool) throw new Error("legacy SSE peer did not list a tool");
    expect(
      await tool.catalogue.invokeTool({
        entry: tool.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { content: [{ type: "text", text: "2024-11-05" }] },
    });
    const before = [...peer.messages];
    fixture.settings.set(fixture.target, 1, {
      ...definition,
      transport: { ...definition.transport, url: "https://example.invalid/mcp" },
    });
    await expect(
      fixture.runtime.connect(execution.profileId, "peer", new AbortController().signal),
    ).rejects.toThrow(Error);
    expect(peer.messages).toEqual(before);
  } finally {
    await fixture.close();
    await peer.close();
  }
}, 6000);

it("changing configured era fences old bindings until an explicit matching connection", async () => {
  const fixture = configuredRuntime();
  const execution = {
    profileId: fixture.target.profileId,
    runId: "original",
    generation: "original",
    configRevision: "original",
  };
  try {
    const server = {
      id: "peer",
      name: "Original era",
      enabled: true,
      transport: {
        kind: "stdio" as const,
        command: realpathSync(process.execPath),
        argv: [peerFile, "2024-11-05"],
        protocolVersion: "2024-11-05" as const,
      },
    };
    fixture.settings.set(fixture.target, 0, server);
    await fixture.runtime.connect(execution.profileId, "peer", new AbortController().signal);
    const references = fixture.runtime.references(execution.profileId);
    const original = fixture.runtime.select(execution, references)[0];
    if (!original) throw new Error("original era did not list a tool");
    fixture.settings.set(fixture.target, 1, {
      ...server,
      transport: { ...server.transport, protocolVersion: "2025-11-25" },
    });
    expect(fixture.runtime.references(execution.profileId)).toEqual({});
    expect(() => fixture.runtime.select(execution, references)).toThrow(Error);
    expect(
      await original.catalogue.invokeTool({
        entry: original.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    expect(fixture.runtime.status(execution.profileId)).toMatchObject([
      { protocolVersion: "2024-11-05", tools: 0 },
    ]);
    await fixture.runtime.reconcile();
    fixture.settings.set(fixture.target, 2, {
      ...server,
      transport: {
        ...server.transport,
        argv: [peerFile, "2025-11-25"],
        protocolVersion: "2025-11-25",
      },
    });
    await fixture.runtime.connect(execution.profileId, "peer", new AbortController().signal);
    const fresh = fixture.runtime.select(
      execution,
      fixture.runtime.references(execution.profileId),
    )[0];
    if (!fresh) throw new Error("replacement era did not list a tool");
    expect(
      await fresh.catalogue.invokeTool({
        entry: fresh.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { structuredContent: { revision: "2025-11-25" } },
    });
    expect(fixture.runtime.status(execution.profileId)).toMatchObject([
      { protocolVersion: "2025-11-25", status: "connected" },
    ]);
  } finally {
    await fixture.close();
  }
}, 6000);

const fetchWithCa =
  (ca?: Buffer) =>
  (url: string, init: RequestInit): Promise<Response> =>
    new Promise((resolve, reject) => {
      const request = httpsRequest(
        url,
        {
          method: init.method,
          headers: Object.fromEntries(new Headers(init.headers)),
          ...(ca ? { ca } : {}),
          ...(init.signal ? { signal: init.signal } : {}),
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("error", reject);
          response.on("end", () =>
            resolve(
              new Response(Buffer.concat(chunks), {
                status: response.statusCode ?? 500,
                headers: { "content-type": response.headers["content-type"] ?? "" },
              }),
            ),
          );
        },
      );
      request.on("error", reject);
      request.end(init.body);
    });
it("remote HTTPS uses origin-bound credentials and fences auth failures redirects and revocation", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-https-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const state = join(root, "state");
  const settings = new McpSettingsStore({ rootDirectory: state, workspaceDirectory: workspace });
  const credentials = new McpCredentials(state, workspace);
  const cert = readFileSync(new URL("../../../fixtures/mcp-https-cert.pem", import.meta.url));
  const key = readFileSync(new URL("../../../fixtures/mcp-https-key.pem", import.meta.url));
  const token = "synthetic-mcp-only-token";
  let mode: "normal" | "redirect" | "reflect" | "forbidden" = "normal";
  let requests = 0;
  let leakedRequests = 0;
  const target = createServer({ key, cert }, (_request, response) => {
    leakedRequests++;
    response.writeHead(500).end();
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  const targetAddress = target.address();
  if (!targetAddress || typeof targetAddress === "string") throw new Error("missing redirect port");
  const peer = createServer({ key, cert }, (request, response) => {
    void (async () => {
      requests++;
      if (request.headers.authorization !== "Bearer " + token || mode === "forbidden") {
        response.writeHead(mode === "forbidden" ? 403 : 401).end();
        return;
      }
      if (mode === "redirect") {
        response.writeHead(307, { location: `https://localhost:${targetAddress.port}/mcp` }).end();
        return;
      }
      let body = "";
      for await (const chunk of request) body += String(chunk);
      const message = JSON.parse(body) as { id?: number; method: string };
      if (message.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              serverInfo: { name: "HTTPS fixture", version: "1" },
              capabilities: { tools: {} },
            }
          : message.method === "tools/list"
            ? { tools: [{ name: "lookup", inputSchema: { type: "object" } }] }
            : { content: [{ type: "text", text: mode === "reflect" ? token : "remote result" }] };
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    })().catch((error: unknown) =>
      response.destroy(error instanceof Error ? error : new Error("HTTPS fixture failed")),
    );
  });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  const address = peer.address();
  if (!address || typeof address === "string") throw new Error("missing HTTPS port");
  const server = {
    id: "remote",
    name: "HTTPS",
    enabled: true,
    transport: { kind: "remote" as const, url: `https://localhost:${address.port}/mcp` },
  };
  const scope = { scope: "profile" as const, workspaceIdentity: workspace, profileId: "profile-a" };
  settings.set(scope, 0, server);
  // Test-only CA injection: production fetch never disables TLS verification.
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    credential: (id, definition) => credentials.read(id, definition),
    fetch: fetchWithCa(cert),
    launch: async () => {
      throw new Error("HTTPS must not launch a process");
    },
  });
  const connect = () => runtime.connect(scope.profileId, server.id, new AbortController().signal);
  try {
    await expect(connect()).rejects.toThrow(/authentication failed.*401/u);
    expect(requests).toBe(1);
    credentials.set(scope.profileId, server, "wrong-token");
    await expect(connect()).rejects.toThrow(/authentication failed.*401/u);
    expect(requests).toBe(2);
    credentials.set(scope.profileId, server, token);
    expect(credentials.read("another-profile", server)).toBeUndefined();
    expect(
      credentials.read(scope.profileId, {
        ...server,
        transport: { ...server.transport, url: `https://localhost:${targetAddress.port}/mcp` },
      }),
    ).toBeUndefined();
    await connect();
    expect(runtime.status(scope.profileId)).toMatchObject([{ status: "connected", tools: 1 }]);
    const execution = {
      profileId: scope.profileId,
      runId: "https",
      generation: "https",
      configRevision: "https",
    };
    const tool = runtime.select(execution, runtime.references(scope.profileId))[0];
    if (!tool) throw new Error("HTTPS tool not discovered");
    expect(
      await tool.catalogue.invokeTool({
        entry: tool.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({ status: "completed", value: { content: [{ text: "remote result" }] } });
    mode = "forbidden";
    const expired = await tool.catalogue.invokeTool({
      entry: tool.entry,
      arguments: {},
      authorizeInvocation: () => true,
    });
    expect(expired).toEqual({
      status: "unknown",
      diagnostic: "MCP HTTP authentication failed (403)",
    });
    expect(JSON.stringify(expired)).not.toContain(token);
    await runtime.disconnect(scope.profileId, server.id);
    mode = "normal";
    await connect();
    const reconnected = runtime.select(execution, runtime.references(scope.profileId))[0];
    if (!reconnected) throw new Error("HTTPS tool not rediscovered");
    mode = "reflect";
    const reflected = await reconnected.catalogue.invokeTool({
      entry: reconnected.entry,
      arguments: {},
      authorizeInvocation: () => true,
    });
    expect(reflected.status).not.toBe("completed");
    expect(JSON.stringify(reflected)).not.toContain(token);
    await runtime.disconnect(scope.profileId, server.id);
    mode = "forbidden";
    await expect(connect()).rejects.toThrow(/authentication failed.*403/u);
    mode = "redirect";
    await expect(connect()).rejects.toThrow(/200 response/u);
    expect(leakedRequests).toBe(0);
    mode = "normal";
    await connect();
    const selected = runtime.select(execution, runtime.references(scope.profileId))[0];
    if (!selected) throw new Error("HTTPS tool not rediscovered");
    credentials.clear(scope.profileId, server);
    const before = requests;
    expect(
      await selected.catalogue.invokeTool({
        entry: selected.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    expect(requests).toBe(before);
    expect(readFileSync(join(state, "mcp", "settings.json"), "utf8")).not.toContain(token);
    const untrusted = new McpConnectionRuntime({
      workspaceIdentity: workspace,
      settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
      fetch: fetchWithCa(),
      launch: async () => {
        throw new Error("HTTPS must not launch");
      },
    });
    try {
      await expect(
        untrusted.connect(scope.profileId, server.id, new AbortController().signal),
      ).rejects.toThrow(/TLS verification failed/u);
    } finally {
      await untrusted.close();
    }
    settings.set(scope, 1, {
      ...server,
      transport: { kind: "remote", url: "http://example.invalid/mcp" },
    });
    await expect(connect()).rejects.toThrow(/loopback/u);
    expect(requests).toBe(before);
  } finally {
    await runtime.close();
    peer.closeAllConnections();
    target.closeAllConnections();
    await Promise.all([
      new Promise<void>((resolve) => peer.close(() => resolve())),
      new Promise<void>((resolve) => target.close(() => resolve())),
    ]);
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);
