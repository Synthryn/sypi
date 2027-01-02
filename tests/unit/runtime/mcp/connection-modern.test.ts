import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { expect, it, vi } from "vitest";
import { httpRevisionFixture, type RevisionPeerOptions } from "../../../fixtures/mcp-revisions.mjs";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { McpConnectionRuntimeOptions } from "../../../../packages/runtime/src/mcp/connection-types.ts";
import { deferred } from "../../../../packages/runtime/src/mcp/http-transport-shared.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

const version = "2026-07-28";
const safe: ControlObject = {
  name: "lookup",
  inputSchema: {
    type: "object",
    properties: { region: { type: "string", "x-mcp-header": "Region" } },
  },
};
async function configured(
  options: RevisionPeerOptions = {},
  overrides: Partial<McpConnectionRuntimeOptions> = {},
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-current-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const peer = await httpRevisionFixture(version, { tools: () => [safe], ...options });
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  const target = {
    scope: "profile" as const,
    workspaceIdentity: workspace,
    profileId: "profile-a",
  };
  settings.set(target, 0, {
    id: "peer",
    name: "Configured current peer",
    enabled: true,
    transport: { kind: "remote", url: peer.endpoint, protocolVersion: version },
  });
  const launches: string[] = [];
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    launch: async ({ server }) => {
      launches.push(server.id);
      throw new Error("current stdio must refuse before launch");
    },
    ...overrides,
  });
  const execution = {
    profileId: target.profileId,
    runId: "selected",
    generation: "selected",
    configRevision: "captured",
  };
  return {
    peer,
    runtime,
    settings,
    target,
    execution,
    launches,
    close: async () => {
      await runtime.close();
      await peer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
function object(value: unknown): ControlObject {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("expected fixture request");
  return value as ControlObject;
}

it("current HTTP selection uses request-local metadata and discloses excluded siblings", async () => {
  const bad: ControlObject = {
    name: "invalid-number-header",
    inputSchema: {
      type: "object",
      properties: { value: { type: "number", "x-mcp-header": "Value" } },
    },
  };
  const f = await configured({ tools: () => [safe, bad] });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const tools = f.runtime.select(f.execution, f.runtime.references(f.target.profileId));
    expect(tools.map((tool) => tool.entry.provenance.name)).toEqual(["lookup"]);
    const tool = tools[0];
    if (!tool) throw new Error("current peer did not expose safe tool");
    expect(
      await tool.catalogue.invokeTool({
        entry: tool.entry,
        arguments: { region: "west" },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { resultType: "complete", structuredContent: { revision: version } },
    });
    expect(f.peer.messages.map((message) => object(message)["method"])).toEqual([
      "server/discover",
      "tools/list",
      "tools/call",
    ]);
    expect(f.runtime.status(f.target.profileId)).toMatchObject([
      {
        protocolVersion: version,
        tools: 1,
        toolNames: [expect.any(String)],
        excludedTools: ["invalid-number-header"],
      },
    ]);
    expect(f.launches).toEqual([]);
  } finally {
    await f.close();
  }
});

it("current HTTP refresh publishes fresh bindings and preserves a busy invocation", async () => {
  let lists = 0;
  const f = await configured({
    tools: () => [{ ...safe, description: ++lists === 1 ? "original" : "changed" }],
  });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const before = f.runtime.references(f.target.profileId);
    const old = f.runtime.select(f.execution, before)[0];
    if (!old) throw new Error("missing original tool");
    const invoked = old.catalogue.invokeTool({
      entry: old.entry,
      arguments: { region: "west" },
      authorizeInvocation: () => true,
    });
    void invoked.catch(() => {});
    await expect(f.runtime.refreshTools(f.target.profileId, "peer")).rejects.toThrow(Error);
    expect(await invoked).toMatchObject({
      status: "completed",
      value: { structuredContent: { revision: version } },
    });
    expect(f.runtime.references(f.target.profileId)).toEqual(before);
    await f.runtime.refreshTools(f.target.profileId, "peer");
    expect(() => f.runtime.select(f.execution, before)).toThrow(Error);
    expect(
      await old.catalogue.invokeTool({
        entry: old.entry,
        arguments: { region: "west" },
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    const fresh = f.runtime.select(f.execution, f.runtime.references(f.target.profileId))[0];
    if (!fresh) throw new Error("missing fresh tool");
    expect(
      await fresh.catalogue.invokeTool({
        entry: fresh.entry,
        arguments: { region: "east" },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({ status: "completed", value: { structuredContent: { revision: version } } });
    expect(
      f.peer.messages.filter((message) => object(message)["method"] === "tools/call"),
    ).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it("failed current refresh withdraws stale generation until fresh explicit discovery", async () => {
  const supported = [version];
  const f = await configured({ supportedVersions: supported });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const old = f.runtime.select(f.execution, f.runtime.references(f.target.profileId))[0];
    if (!old) throw new Error("missing original tool");
    supported[0] = "2025-11-25";
    await expect(f.runtime.refreshTools(f.target.profileId, "peer")).rejects.toThrow(Error);
    expect(f.runtime.references(f.target.profileId)).toEqual({});
    expect(
      await old.catalogue.invokeTool({
        entry: old.entry,
        arguments: { region: "west" },
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    supported[0] = version;
    await f.runtime.refreshTools(f.target.profileId, "peer");
    const fresh = f.runtime.select(f.execution, f.runtime.references(f.target.profileId))[0];
    if (!fresh) throw new Error("missing restored tool");
    expect(
      await fresh.catalogue.invokeTool({
        entry: fresh.entry,
        arguments: { region: "west" },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({ status: "completed" });
    expect(
      f.peer.messages.filter((message) => object(message)["method"] === "tools/call"),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("current HTTP version mismatch refuses without fallback", async () => {
  const f = await configured({ supportedVersions: ["2025-11-25"] });
  try {
    await expect(
      f.runtime.connect(f.target.profileId, "peer", new AbortController().signal),
    ).rejects.toThrow(Error);
    expect(f.peer.messages.map((message) => object(message)["method"])).toEqual([
      "server/discover",
    ]);
    expect(f.runtime.references(f.target.profileId)).toEqual({});
  } finally {
    await f.close();
  }
});

it("current HTTP accepts absent completion tags and supplies request-local client identity", async () => {
  const f = await configured({ omitResultType: true, requireClientInfo: true });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const tool = f.runtime.select(f.execution, f.runtime.references(f.target.profileId))[0];
    if (!tool) throw new Error("compatible peer did not expose a tool");
    expect(
      await tool.catalogue.invokeTool({
        entry: tool.entry,
        arguments: { region: "west" },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({ status: "completed", value: { structuredContent: { revision: version } } });
    expect(f.peer.messages.map((message) => object(message)["method"])).toEqual([
      "server/discover",
      "tools/list",
      "tools/call",
    ]);
  } finally {
    await f.close();
  }
});

it("current HTTP null completion tag remains unknown without replay", async () => {
  const f = await configured({ toolResultType: null });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const tool = f.runtime.select(f.execution, f.runtime.references(f.target.profileId))[0];
    if (!tool) throw new Error("current peer did not expose a tool");
    expect(
      await tool.catalogue.invokeTool({
        entry: tool.entry,
        arguments: { region: "west" },
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "unknown" });
    expect(
      f.peer.messages.filter((message) => object(message)["method"] === "tools/call"),
    ).toHaveLength(1);
    expect(f.runtime.references(f.target.profileId)).toEqual({});
  } finally {
    await f.close();
  }
});

it("gives a server that never answers only the connect timeout the user set", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-budget-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const sockets = new Set<Socket>();
  const silent = createServer(() => {});
  silent.on("connection", (socket) => sockets.add(socket));
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const address = silent.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  settings.set({ scope: "profile", workspaceIdentity: workspace, profileId: "profile-a" }, 0, {
    id: "peer",
    name: "Silent peer",
    enabled: true,
    transport: {
      kind: "remote",
      url: `http://127.0.0.1:${address.port}/mcp`,
      protocolVersion: version,
    },
  });
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    launch: async () => {
      throw new Error("remote server must not launch a process");
    },
    budget: () => ({ connectMs: 1000, sessionMs: 60_000 }),
  });
  try {
    // The 10 s default connect budget would outlive this test's timeout.
    await expect(
      runtime.connect("profile-a", "peer", new AbortController().signal),
    ).rejects.toThrow(Error);
  } finally {
    await runtime.close();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => silent.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

it("a server's tool filter keeps hidden tools from selection and reports them", async () => {
  const other: ControlObject = { ...safe, name: "lookup-other" };
  const f = await configured({ tools: () => [safe, other] });
  try {
    f.settings.set(f.target, 1, {
      id: "peer",
      name: "Configured current peer",
      enabled: true,
      tools: { exclude: ["lookup-other"] },
      transport: { kind: "remote", url: f.peer.endpoint, protocolVersion: version },
    });
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const tools = f.runtime.select(f.execution, f.runtime.references(f.target.profileId));
    expect(tools.map((tool) => tool.entry.provenance.name)).toEqual(["lookup"]);
    expect(f.runtime.status(f.target.profileId)).toMatchObject([
      { tools: 1, toolNames: ["lookup"], hiddenTools: ["lookup-other"] },
    ]);
    // Control: with no filter both are offered.
    f.settings.set(f.target, 2, {
      id: "peer",
      name: "Configured current peer",
      enabled: true,
      transport: { kind: "remote", url: f.peer.endpoint, protocolVersion: version },
    });
    expect(f.runtime.status(f.target.profileId)).toMatchObject([{ tools: 2, hiddenTools: [] }]);
  } finally {
    await f.close();
  }
});

const named = (name: string): ControlObject => ({ name, inputSchema: { type: "object" } });
const listening = { tools: { listChanged: true } };
const toolNames = (f: Awaited<ReturnType<typeof configured>>) =>
  f.runtime.status(f.target.profileId)[0]?.toolNames;
const select = (f: Awaited<ReturnType<typeof configured>>) => {
  const tool = f.runtime.select(f.execution, f.runtime.references(f.target.profileId))[0];
  if (!tool) throw new Error("no tool to call");
  return tool;
};
const run = (tool: ReturnType<typeof select>) =>
  tool.catalogue.invokeTool({ entry: tool.entry, arguments: {}, authorizeInvocation: () => true });

it("keeps the old tools until a changed list is in, and runs none of them meanwhile", async () => {
  let listed = "old";
  const f = await configured({ capabilities: listening, tools: () => [named(listed)] });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const old = select(f);
    listed = "new";
    f.peer.notify("notifications/tools/list_changed");
    await vi.waitFor(async () => expect(await run(old)).toEqual({ status: "denied" }));
    expect(toolNames(f)).toEqual(["old"]);
    await vi.waitFor(() => expect(toolNames(f)).toEqual(["new"]), 5_000);
    expect(await run(select(f))).toMatchObject({ status: "completed" });
    // The fresh list is listened for as well.
    listed = "newest";
    f.peer.notify("notifications/tools/list_changed");
    await vi.waitFor(() => expect(toolNames(f)).toEqual(["newest"]), 5_000);
  } finally {
    await f.close();
  }
});

it("reads the list again when it changes while it is being read", async () => {
  let lists = 0;
  const f = await configured({
    capabilities: listening,
    tools: () => {
      if (++lists === 2) f.peer.notify("notifications/tools/list_changed");
      return [named(`list-${lists}`)];
    },
  });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    f.peer.notify("notifications/tools/list_changed");
    await vi.waitFor(() => expect(toolNames(f)).toEqual(["list-3"]), 5_000);
  } finally {
    await f.close();
  }
});

it("withdraws the tools when a changed list cannot be read", async () => {
  const supported = [version];
  const f = await configured({ capabilities: listening, supportedVersions: supported });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    supported[0] = "2025-11-25";
    f.peer.notify("notifications/tools/list_changed");
    await vi.waitFor(() => expect(toolNames(f)).toEqual([]), 5_000);
    await f.peer.waitForListeners(0);
    supported[0] = version;
    await f.runtime.refreshTools(f.target.profileId, "peer");
    expect(toolNames(f)).toEqual(["lookup"]);
  } finally {
    await f.close();
  }
});

const until = async (done: () => boolean) => {
  while (!done()) await new Promise((resolve) => setImmediate(resolve));
};

it("leaves a call that just ended time to be recorded before it reads a changed list", async () => {
  let listed = "old";
  const reply = deferred<void>();
  const whileListing: unknown[] = [];
  let onList: (() => unknown) | undefined;
  const f = await configured(
    {
      capabilities: listening,
      tools: () => {
        onList?.();
        return [named(listed)];
      },
    },
    {
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (typeof init.body === "string" && init.body.includes('"tools/call"'))
          await reply.promise;
        return response;
      },
    },
  );
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const tool = select(f);
    const allowed = () =>
      tool.authorizeInvocation?.({
        entry: tool.entry,
        arguments: {},
        execution: f.execution,
        scope: { identity, clientId: "client", submissionId: "submission" },
      });
    // Only the runtime's timers stand still; the server and its streams go on.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const call = run(tool);
    listed = "new";
    f.peer.notify("notifications/tools/list_changed");
    await until(() => tool.catalogue.stale === true);
    vi.advanceTimersByTime(200);
    reply.resolve();
    expect(await call).toMatchObject({ status: "completed" });
    vi.advanceTimersByTime(200);
    expect(allowed()).toBe(true);
    expect(await run(tool)).toEqual({ status: "denied" });
    onList = () => whileListing.push(allowed(), run(tool));
    vi.advanceTimersByTime(50);
    await until(() => toolNames(f)?.[0] === "new");
    expect(allowed()).toBe(false);
    // No new call gets through while the list is being read.
    expect(await Promise.all(whileListing)).toEqual([false, { status: "denied" }]);
  } finally {
    vi.useRealTimers();
    await f.close();
  }
});

it("still hears of changed resources after the tools were read again", async () => {
  let listed = "old";
  const f = await configured({
    capabilities: { ...listening, resources: { subscribe: true } },
    tools: () => [named(listed)],
    contextReply: (message) =>
      message["method"] === "resources/list"
        ? { resources: [{ uri: "file:///watched", name: "Watched" }] }
        : undefined,
  });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    listed = "new";
    f.peer.notify("notifications/tools/list_changed");
    await vi.waitFor(() => expect(toolNames(f)).toEqual(["new"]), 5_000);
    const watched = () =>
      f.peer.messages.filter(
        (message) =>
          object(message)["method"] === "subscriptions/listen" &&
          JSON.stringify(message).includes("file:///watched"),
      );
    await vi.waitFor(() => expect(watched()).toHaveLength(2), 5_000);
  } finally {
    await f.close();
  }
});

it("hands a refused resource read over as a failed result, but not a refused listing", async () => {
  let listable = true;
  const f = await configured({
    capabilities: { resources: {} },
    contextReply: (message) =>
      message["method"] === "resources/list" && listable
        ? { resources: [{ uri: "file:///gone", name: "Gone" }] }
        : undefined,
  });
  try {
    const { profileId } = f.target;
    await f.runtime.connect(profileId, "peer", new AbortController().signal);
    const [entry] = (await f.runtime.pageContexts(profileId, "peer")).entries;
    if (!entry) throw new Error("no resource to read");
    const selected = f.runtime.selectContext(profileId, "peer", entry.reference);
    expect(await selected.invoke({ arguments: {}, authorizeInvocation: () => true })).toEqual({
      status: "completed",
      value: {
        isError: true,
        content: [{ type: "text", text: "MCP error -32601: Unsupported context method" }],
      },
    });
    listable = false;
    await expect(f.runtime.pageContexts(profileId, "peer")).rejects.toThrow("did not complete");
  } finally {
    await f.close();
  }
});
