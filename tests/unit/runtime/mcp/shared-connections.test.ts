import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { startOwnedSession } from "../../../../packages/runtime/src/commands/process-runner.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import { SharedMcpConnections } from "../../../../packages/runtime/src/mcp/shared-connections.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { eventually } from "../../../helpers/eventually.ts";

const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));

function setup(idleStopMinutes = 0) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-shared-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  const configure = (profileId: string, tag: string, enabled = true) =>
    settings.set(
      { scope: "profile", workspaceIdentity: workspace, profileId },
      settings.read().revision,
      {
        id: "server",
        name: "Controlled peer",
        enabled,
        transport: {
          kind: "stdio",
          command: realpathSync(process.execPath),
          argv: [
            fixture,
            "2025-11-25",
            join(workspace, `starts-${tag}`),
            "static",
            join(root, tag),
          ],
        },
      },
    );
  const launches: string[] = [];
  const stopped: string[] = [];
  const registry = new SharedMcpConnections();
  const runtimes: McpConnectionRuntime[] = [];
  const client = (
    shared: boolean,
    extra: Partial<ConstructorParameters<typeof McpConnectionRuntime>[0]> = {},
  ) => {
    const runtime = new McpConnectionRuntime({
      workspaceIdentity: workspace,
      settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
      idleStopMinutes: () => idleStopMinutes,
      ...(shared ? { shared: () => registry } : {}),
      ...extra,
      launch: async ({ profileId, server, signal, onStdout }) => {
        const label = `${profileId}:${server.transport.argv.at(-1)}`;
        launches.push(label);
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
        void session.completed.then(() => stopped.push(label));
        const settled = (async () =>
          (await session.completed).status === "exited"
            ? ("completed" as const)
            : ("unknown" as const))();
        return { session, settled };
      },
    });
    runtimes.push(runtime);
    return runtime;
  };
  return {
    configure,
    client,
    settings,
    workspace,
    launches,
    stopped,
    close: async () => {
      await Promise.all(runtimes.map((runtime) => runtime.close()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const connect = (runtime: McpConnectionRuntime, profile: string) =>
  runtime.connect(profile, "server", new AbortController().signal);

it("two clients with the same profile and configuration spawn one process", async () => {
  const f = setup();
  try {
    f.configure("a", "one");
    const [first, second] = [f.client(true), f.client(true)];
    await connect(first, "a");
    await connect(second, "a");
    expect(f.launches).toHaveLength(1);
    expect(first.status("a")[0]?.status).toBe("connected");
    expect(second.status("a")[0]?.status).toBe("connected");
    await first.disconnect("a", "server");
    expect(first.status("a")[0]?.status).toBe("disconnected");
    expect(second.status("a")[0]?.status).toBe("connected");
    expect(f.stopped).toEqual([]);
  } finally {
    await f.close();
  }
}, 10_000);

it("revocation stops the profile's stdio process even while another client holds it", async () => {
  const f = setup();
  try {
    f.configure("a", "one");
    f.configure("b", "one");
    const [first, second] = [f.client(true), f.client(true)];
    await connect(first, "a");
    await connect(second, "a");
    await connect(first, "b");
    first.stopStdio("a");
    await eventually(() => expect(f.stopped).toEqual([expect.stringMatching(/^a:/)]));
    expect(first.status("a")[0]?.status).toBe("disconnected");
    expect(first.status("b")[0]?.status).toBe("connected");
    // Each holder's next message starts it again, once between them.
    await first.wake("a");
    await second.wake("a");
    expect(f.launches).toHaveLength(3);
    expect(second.status("a")[0]?.status).toBe("connected");
  } finally {
    await f.close();
  }
}, 10_000);

it("another profile or a changed configuration spawns a separate process; the old one drains", async () => {
  const f = setup();
  try {
    f.configure("a", "one");
    f.configure("b", "one");
    const [first, second, third] = [f.client(true), f.client(true), f.client(true)];
    await connect(first, "a");
    await connect(second, "b");
    expect(f.launches).toHaveLength(2);
    f.configure("a", "two");
    await connect(third, "a");
    expect(f.launches).toHaveLength(3);
    expect(f.launches[2]).toContain("two");
    expect(second.status("b")[0]?.status).toBe("connected");
    expect(first.status("a")[0]?.status).toBe("disconnected");
    expect(f.stopped).toEqual([]);
    await first.reconcile();
    expect(f.stopped).toHaveLength(1);
    expect(f.stopped[0]).toContain("one");
    expect(third.status("a")[0]?.status).toBe("connected");
  } finally {
    await f.close();
  }
}, 15_000);

it("the last release stops the process after the idle window, and a reopen before it reuses it", async () => {
  const f = setup(1);
  try {
    f.configure("a", "one");
    const [first, second] = [f.client(true), f.client(true)];
    await connect(first, "a");
    await connect(second, "a");
    // The one-minute window passes only when this test moves the clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await first.disconnect("a", "server");
    await second.disconnect("a", "server");
    vi.advanceTimersByTime(59_000);
    expect(f.stopped).toEqual([]);
    const third = f.client(true);
    await connect(third, "a");
    expect(f.launches).toHaveLength(1);
    await third.disconnect("a", "server");
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    await eventually(() => expect(f.stopped).toHaveLength(1));
    await connect(third, "a");
    expect(f.launches).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    await f.close();
  }
}, 15_000);

it("with sharing off every client spawns its own process and a disconnect stops it", async () => {
  const f = setup();
  try {
    f.configure("a", "one");
    const [first, second] = [f.client(false), f.client(false)];
    await connect(first, "a");
    await connect(second, "a");
    expect(f.launches).toHaveLength(2);
    await first.disconnect("a", "server");
    expect(f.stopped).toHaveLength(1);
    expect(second.status("a")[0]?.status).toBe("connected");
  } finally {
    await f.close();
  }
}, 10_000);

it("after the creator lets go, the remaining holder keeps its authority and answers server requests", async () => {
  const f = setup();
  try {
    f.configure("a", "one");
    let creatorGone = false;
    const answered = { creator: 0, joiner: 0 };
    const handlers = (who: "creator" | "joiner") => ({
      capabilities: { elicitation: { form: {} } },
      sharesRoots: () => false,
      handle: async () => {
        answered[who]++;
        return { result: { action: "decline" } };
      },
    });
    const creator = f.client(true, {
      client: () => handlers("creator"),
      settings: (id) => {
        const all = resolveEffectiveMcpSettings(f.settings.read(), f.workspace, id);
        return creatorGone ? { ...all, servers: {} } : all;
      },
    });
    const joiner = f.client(true, { client: () => handlers("joiner") });
    await connect(creator, "a");
    await connect(joiner, "a");
    await creator.disconnect("a", "server");
    // The creator's own settings no longer name the server; the joiner's still do.
    creatorGone = true;
    await joiner.refreshTools("a", "server");
    expect(joiner.status("a")[0]?.status).toBe("connected");
    const [tool] = joiner.select({ profileId: "a" } as never, joiner.references("a"));
    if (!tool) throw new Error("no tool selected");
    const result = await tool.catalogue.invokeTool({
      entry: tool.entry,
      arguments: { elicit: true },
      authorizeInvocation: () => true,
    });
    expect(result.status).toBe("completed");
    expect(answered).toEqual({ creator: 0, joiner: 1 });
  } finally {
    await f.close();
  }
}, 10_000);

it("a kept process stops as soon as its server is disabled or its stored values change", async () => {
  const f = setup(5);
  try {
    let envRevision = "1";
    const runtime = f.client(true, { envRevision: () => envRevision });
    f.configure("a", "one");
    await connect(runtime, "a");
    await runtime.disconnect("a", "server");
    await runtime.reconcile();
    expect(f.stopped).toEqual([]);
    expect(runtime.status("a")[0]).toMatchObject({
      status: "disconnected",
      commandOutcome: "running",
    });
    envRevision = "2";
    await runtime.reconcile();
    expect(f.stopped).toHaveLength(1);
    expect(runtime.status("a")[0]?.commandOutcome).not.toBe("running");
    await connect(runtime, "a");
    f.configure("a", "one", false);
    await runtime.disconnect("a", "server");
    expect(f.stopped).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 10_000);
