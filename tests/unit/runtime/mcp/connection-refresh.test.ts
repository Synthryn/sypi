import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

async function controlledCatalogue(mode: "refresh" | "static") {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-refresh-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const profileId = "profile-a";
  const calls = join(workspace, "calls.ndjson");
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  settings.set({ scope: "profile", workspaceIdentity: workspace, profileId }, 0, {
    id: "server",
    name: "Controlled peer",
    enabled: true,
    transport: {
      kind: "stdio",
      command: realpathSync(process.execPath),
      argv: [fixture, "2025-11-25", join(workspace, "starts"), mode, calls],
    },
  });
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    // This trusted fixture launcher tests discovery, not the separate application consent boundary.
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
      const settled = (async () =>
        (await session.completed).status === "exited"
          ? ("completed" as const)
          : ("unknown" as const))();
      return { session, settled };
    },
  });
  const close = async () => {
    await runtime.close();
    rmSync(root, { recursive: true, force: true });
  };
  try {
    await runtime.connect(profileId, "server", new AbortController().signal);
    return { runtime, profileId, calls, close };
  } catch (error) {
    await close();
    throw error;
  }
}

it("explicit discovery refresh refuses old schema bindings and permits fresh selection", async () => {
  const fixture = await controlledCatalogue("refresh");
  const execution = {
    profileId: fixture.profileId,
    runId: "admitted",
    generation: "admitted",
    configRevision: "captured",
  };
  try {
    const before = fixture.runtime.references(fixture.profileId);
    const old = fixture.runtime.select(execution, before)[0];
    if (!old) throw new Error("controlled peer did not expose echo");
    expect(old.entry.descriptor["inputSchema"]).toEqual({
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
    });
    await fixture.runtime.refreshTools(fixture.profileId, "server");
    expect(() => fixture.runtime.select(execution, before)).toThrow(Error);
    expect(
      await old.catalogue.invokeTool({
        entry: old.entry,
        arguments: { value: "old" },
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    expect(existsSync(fixture.calls)).toBe(false);
    const fresh = fixture.runtime.select(
      execution,
      fixture.runtime.references(fixture.profileId),
    )[0];
    if (!fresh) throw new Error("refreshed peer did not expose echo");
    expect(fresh.entry.descriptor["inputSchema"]).toEqual({
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
    });
    expect(
      await fresh.catalogue.invokeTool({
        entry: fresh.entry,
        arguments: { value: 42 },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { structuredContent: { revision: "2025-11-25" } },
    });
    expect(
      readFileSync(fixture.calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown),
    ).toEqual([
      { name: "echo", arguments: { value: 42 }, _meta: { progressToken: expect.any(String) } },
    ]);
  } finally {
    await fixture.close();
  }
});

it("busy discovery refresh preserves the active real tool call and its binding", async () => {
  const fixture = await controlledCatalogue("static");
  const execution = {
    profileId: fixture.profileId,
    runId: "active",
    generation: "active",
    configRevision: "captured",
  };
  try {
    const before = fixture.runtime.references(fixture.profileId);
    const selected = fixture.runtime.select(execution, before)[0];
    if (!selected) throw new Error("controlled peer did not expose echo");
    const invoked = selected.catalogue.invokeTool({
      entry: selected.entry,
      arguments: {},
      authorizeInvocation: () => true,
    });
    void invoked.catch(() => {});
    await expect(fixture.runtime.refreshTools(fixture.profileId, "server")).rejects.toThrow(Error);
    expect(await invoked).toMatchObject({
      status: "completed",
      value: { structuredContent: { revision: "2025-11-25" } },
    });
    expect(fixture.runtime.references(fixture.profileId)).toEqual(before);
    expect(
      readFileSync(fixture.calls, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown),
    ).toEqual([{ name: "echo", arguments: {}, _meta: { progressToken: expect.any(String) } }]);
  } finally {
    await fixture.close();
  }
});
