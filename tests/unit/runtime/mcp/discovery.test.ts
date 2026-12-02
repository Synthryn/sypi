import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { object } from "../../../helpers/service-provider-rpc.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  parseMcpServerSetting,
  type McpServerSetting,
} from "../../../../packages/runtime/src/mcp/settings.ts";
import { filterCurrentModelTools } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { prepareFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";

async function configured(discovery?: McpServerSetting["discovery"]) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-discovery-"));
  mkdirSync(join(root, "workspace"));
  const peer = await httpRevisionFixture("2026-07-28", {
    tools: () => ["lookup", "weather"].map((name) => ({ name, inputSchema: { type: "object" } })),
  });
  let setting = parseMcpServerSetting({
    id: "peer",
    name: "Discovery fixture",
    enabled: true,
    ...(discovery ? { discovery } : {}),
    transport: { kind: "remote", url: peer.endpoint, protocolVersion: "2026-07-28" },
  });
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: join(root, "workspace"),
    settings: () => ({
      revision: 1,
      servers: { peer: { definition: setting, source: "profile" } },
    }),
    launch: async () => {
      throw new Error("remote fixture cannot launch");
    },
  });
  const execution = {
    profileId: "profile",
    runId: "run",
    generation: "generation",
    configRevision: "revision",
  };
  await runtime.connect(execution.profileId, "peer", new AbortController().signal);
  return {
    runtime,
    execution,
    peer,
    disable: () => {
      setting = { ...setting, enabled: false };
    },
    select: () => runtime.select(execution, runtime.references(execution.profileId)),
    close: async () => {
      await runtime.close();
      await peer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("legacy profiles publish all tools; pinned profiles publish only exact pinned names", async () => {
  for (const discovery of [
    undefined,
    { strategy: "pinned", tools: ["lookup", "missing"] } as const,
  ]) {
    const f = await configured(discovery);
    try {
      const tools = filterCurrentModelTools(f.select());
      expect(tools.map((tool) => tool.entry.descriptor["name"])).toEqual(
        discovery ? ["lookup"] : ["lookup", "weather"],
      );
      expect(f.runtime.status(f.execution.profileId)[0]?.stalePinnedTools).toEqual(
        discovery ? ["missing"] : [],
      );
      const tool = tools[0];
      if (!tool || "plugin" in tool) throw new Error("missing permitted control");
      const call = [{ callId: "pin", itemId: "pin", name: tool.alias, arguments: "{}" }];
      expect(
        prepareFileToolBatch(call, new Set(), false, false, false, false, tools, []).status,
      ).toBe(discovery ? "invalid" : "valid");
      expect(
        prepareFileToolBatch(call, new Set(), false, false, false, false, tools, tools).status,
      ).toBe("valid");
      expect(
        await tool.catalogue.invokeTool({
          entry: tool.entry,
          arguments: {},
          authorizeInvocation: () => true,
        }),
      ).toMatchObject({ status: "completed" });
      f.disable();
      expect(
        await tool.catalogue.invokeTool({
          entry: tool.entry,
          arguments: {},
          authorizeInvocation: () => true,
        }),
      ).toEqual({ status: "denied" });
      expect(f.select()).toEqual([]);
      expect(f.runtime.status(f.execution.profileId)[0]?.stalePinnedTools).toEqual(
        discovery ? null : [],
      );
    } finally {
      await f.close();
    }
  }
}, 6000);

it("on-demand publishes only search until a bounded match, without authorizing unpublished calls", async () => {
  const f = await configured({ strategy: "on-demand" });
  try {
    const tools = f.select();
    const before = filterCurrentModelTools(tools);
    expect(before.map((tool) => tool.alias)).toEqual(["search_mcp_tools"]);
    const search = before[0];
    const hidden = tools.find((tool) => tool.entry.provenance.name === "lookup");
    if (!search || "plugin" in search || !hidden) throw new Error("missing discovery fixture");
    expect(
      await hidden.catalogue.invokeTool({
        entry: hidden.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    const lookup = async (query: string) =>
      search.catalogue.invokeTool({
        entry: search.entry,
        arguments: { query },
        authorizeInvocation: () => true,
      });
    expect(await lookup("absent")).toMatchObject({ status: "completed", value: { found: false } });
    expect(await lookup("x".repeat(257))).toEqual({ status: "denied" });
    expect(filterCurrentModelTools(tools)).toEqual(before);
    expect(await lookup("lookup")).toMatchObject({
      status: "completed",
      value: { alias: hidden.alias, descriptor: hidden.entry.descriptor },
    });
    expect(filterCurrentModelTools(tools).map((tool) => tool.entry.descriptor["name"])).toEqual([
      "lookup",
      "search_mcp_tools",
    ]);
    expect(
      prepareFileToolBatch(
        [{ callId: "hidden", itemId: "hidden", name: hidden.alias, arguments: "{}" }],
        new Set(),
        false,
        false,
        false,
        false,
        tools,
        before,
      ),
    ).toEqual({ status: "invalid", reason: "unsupported-tool" });
    expect(
      await hidden.catalogue.invokeTool({
        entry: hidden.entry,
        arguments: {},
        authorizeInvocation: () => false,
      }),
    ).toEqual({ status: "denied" });
    expect(
      await hidden.catalogue.invokeTool({
        entry: hidden.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({ status: "completed" });
    expect(
      f.peer.messages.filter((message) => object(message)["method"] === "tools/call"),
    ).toHaveLength(1);
    f.disable();
    expect(filterCurrentModelTools(tools)).toEqual([]);
    expect(await lookup("weather")).toEqual({ status: "denied" });
    expect(
      await hidden.catalogue.invokeTool({
        entry: hidden.entry,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    expect(f.select()).toEqual([]);
  } finally {
    await f.close();
  }
}, 6000);

it("discovery settings reject invalid strategies, pins and extra fields", () => {
  const server = {
    id: "peer",
    name: "Peer",
    enabled: true,
    transport: { kind: "stdio", command: "/fixture", argv: [] },
  };
  for (const discovery of [
    null,
    "all",
    {},
    { strategy: "automatic" },
    { strategy: "pinned" },
    { strategy: "pinned", tools: ["lookup", "lookup"] },
    { strategy: "pinned", tools: [3] },
    { strategy: "pinned", tools: [""] },
    { strategy: "pinned", tools: Array(501).fill("lookup") },
    { strategy: "all", tools: [] },
    { strategy: "on-demand", grant: true },
  ])
    expect(() => parseMcpServerSetting({ ...server, discovery })).toThrow(TypeError);
  expect(parseMcpServerSetting(server).discovery).toBeUndefined();
  expect(
    parseMcpServerSetting({ ...server, discovery: { strategy: "pinned", tools: [] } }).discovery,
  ).toEqual({ strategy: "pinned", tools: [] });
});
