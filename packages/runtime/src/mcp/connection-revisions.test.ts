import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../../tests/fixtures/mcp-revisions.mjs";
import { startOwnedSession } from "../commands/process-runner.ts";
import { McpConnectionRuntime } from "./connection-runtime.ts";
import { McpSettingsStore, resolveEffectiveMcpSettings } from "./settings.ts";
import type { McpProtocolVersion } from "./current-lifecycle.ts";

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
        deadlineMs: 4000,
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
const peerFile = fileURLToPath(
  new URL("../../../../tests/fixtures/mcp-revisions.mjs", import.meta.url),
);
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
