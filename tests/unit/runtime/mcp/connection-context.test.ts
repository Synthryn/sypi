import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { httpRevisionFixture, type RevisionPeerOptions } from "../../../fixtures/mcp-revisions.mjs";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

async function configured(
  contextReply: NonNullable<RevisionPeerOptions["contextReply"]>,
  capabilities: ControlObject = {
    resources: { listChanged: true },
    prompts: { listChanged: true },
  },
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-context-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const peer = await httpRevisionFixture("2026-07-28", {
    capabilities,
    contextReply,
    requireClientInfo: true,
    omitResultType: true,
  });
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  const target = {
    scope: "profile" as const,
    workspaceIdentity: workspace,
    profileId: "profile-a",
  };
  const server = {
    id: "peer",
    name: "Context only peer",
    enabled: true,
    transport: {
      kind: "remote" as const,
      url: peer.endpoint,
      protocolVersion: "2026-07-28" as const,
    },
  };
  settings.set(target, 0, server);
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (profileId) => resolveEffectiveMcpSettings(settings.read(), workspace, profileId),
    launch: async () => {
      throw new Error("HTTP context must not launch a command");
    },
  });
  return {
    peer,
    runtime,
    settings,
    target,
    server,
    close: async () => {
      await runtime.close();
      await peer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
function object(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function params(message: ControlObject): ControlObject {
  const value = message["params"];
  if (!object(value)) throw new Error("missing context parameters");
  return value;
}
function listed(message: ControlObject): ControlObject | undefined {
  if (message["method"] === "resources/list")
    return { resources: [{ uri: "file:///project/readme.txt", name: "Project readme" }] };
  if (message["method"] === "prompts/list")
    return { prompts: [{ name: "review", arguments: [{ name: "code", required: true }] }] };
  return undefined;
}

it("current HTTP context selection supports resource and prompt only servers without tool discovery", async () => {
  const f = await configured((message) => {
    const metadata = listed(message);
    if (metadata) return metadata;
    const value = params(message);
    if (message["method"] === "resources/read" && value["uri"] === "file:///project/readme.txt")
      return {
        contents: [{ uri: "file:///project/readme.txt", text: "retained project context" }],
      };
    const args = value["arguments"];
    if (
      message["method"] === "prompts/get" &&
      value["name"] === "review" &&
      object(args) &&
      args["code"] === "review me"
    )
      return {
        messages: [
          {
            role: "user",
            content: { type: "text", text: "Server-owned review context, not user authority" },
          },
        ],
      };
    return undefined;
  });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    expect(f.runtime.status(f.target.profileId)).toMatchObject([{ status: "connected", tools: 0 }]);
    const page = await f.runtime.pageContexts(f.target.profileId, "peer");
    const resource = page.entries.find((entry) => entry.family === "resources");
    const prompt = page.entries.find((entry) => entry.family === "prompts");
    if (!resource || !prompt) throw new Error("advertised context capabilities were not exposed");
    const selected = f.runtime.selectContext(f.target.profileId, "peer", resource.reference);
    const beforeDenied = f.peer.messages.length;
    expect(await selected.invoke({ arguments: {}, authorizeInvocation: () => false })).toEqual({
      status: "denied",
    });
    expect(f.peer.messages.length).toBe(beforeDenied);
    expect(await selected.invoke({ arguments: {}, authorizeInvocation: () => true })).toMatchObject(
      {
        status: "completed",
        value: {
          contents: [{ uri: "file:///project/readme.txt", text: "retained project context" }],
        },
      },
    );
    expect(
      await f.runtime.selectContext(f.target.profileId, "peer", prompt.reference).invoke({
        arguments: { code: "review me", region: "not-a-tool-header" },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: {
        messages: [{ content: { text: "Server-owned review context, not user authority" } }],
      },
    });
    expect(f.peer.messages.map((message) => (message as ControlObject)["method"])).toEqual([
      "server/discover",
      "subscriptions/listen",
      "resources/list",
      "prompts/list",
      "subscriptions/listen",
      "resources/read",
      "prompts/get",
    ]);
    const beforeScopeChange = f.peer.messages.length;
    expect(() => f.runtime.selectContext("profile-b", "peer", resource.reference)).toThrow(Error);
    f.settings.set(f.target, 1, { ...f.server, enabled: false });
    expect(selected.current()).toBe(false);
    expect(await selected.invoke({ arguments: {}, authorizeInvocation: () => true })).toEqual({
      status: "denied",
    });
    expect(f.peer.messages.length).toBe(beforeScopeChange);
  } finally {
    await f.close();
  }
}, 6000);

it("current HTTP context completion rejects input-required and remains explicitly refreshable", async () => {
  let complete = false;
  let reads = 0;
  const f = await configured((message) => {
    const metadata = listed(message);
    if (metadata) return metadata;
    if (message["method"] !== "resources/read") return undefined;
    reads++;
    return complete
      ? { contents: [{ uri: "file:///project/readme.txt", text: "explicit completed read" }] }
      : { resultType: "input_required", inputRequests: [], requestState: "do-not-replay" };
  });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    const first = (await f.runtime.pageContexts(f.target.profileId, "peer")).entries.find(
      (entry) => entry.family === "resources",
    );
    if (!first) throw new Error("missing resource declaration");
    const stale = f.runtime.selectContext(f.target.profileId, "peer", first.reference);
    expect(await stale.invoke({ arguments: {}, authorizeInvocation: () => true })).toEqual({
      status: "unknown",
    });
    expect(reads).toBe(1);
    expect(stale.current()).toBe(false);
    expect(() => f.runtime.selectContext(f.target.profileId, "peer", first.reference)).toThrow(
      Error,
    );
    complete = true;
    const fresh = (await f.runtime.pageContexts(f.target.profileId, "peer")).entries.find(
      (entry) => entry.family === "resources",
    );
    if (!fresh) throw new Error("missing refreshed resource declaration");
    expect(fresh.reference).not.toBe(first.reference);
    expect(reads).toBe(1);
    expect(
      await f.runtime
        .selectContext(f.target.profileId, "peer", fresh.reference)
        .invoke({ arguments: {}, authorizeInvocation: () => true }),
    ).toMatchObject({
      status: "completed",
      value: { contents: [{ text: "explicit completed read" }] },
    });
    expect(reads).toBe(2);
  } finally {
    await f.close();
  }
}, 6000);

it("explicit profile prompt mappings require invocation consent and never auto expand", async () => {
  let gets = 0;
  let receivedArguments: ControlValue | undefined;
  const f = await configured((message) => {
    const metadata = listed(message);
    if (metadata) return metadata;
    if (message["method"] === "prompts/get") {
      gets++;
      receivedArguments = params(message)["arguments"];
      return { messages: [{ role: "user", content: { type: "text", text: "Mapped prompt" } }] };
    }
    return undefined;
  });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    await expect(
      f.runtime.selectPromptCommand(f.target.profileId, "peer", "review"),
    ).rejects.toThrow("not mapped");
    f.settings.set(f.target, 1, { ...f.server, promptCommands: { "review-code": "review" } });
    expect(gets).toBe(0);
    const selected = await f.runtime.selectPromptCommand(f.target.profileId, "peer", "review-code");
    expect(selected.entry).toMatchObject({
      family: "prompts",
      target: "review",
      provenance: {
        protocolVersion: "2026-07-28",
      },
    });
    expect(gets).toBe(0);
    expect(
      await selected.invoke({
        arguments: { code: "selected code" },
        authorizeInvocation: () => false,
      }),
    ).toEqual({ status: "denied" });
    expect(gets).toBe(0);
    expect(
      await selected.invoke({
        arguments: { code: "selected code" },
        authorizeInvocation: () => true,
      }),
    ).toMatchObject({
      status: "completed",
      value: { messages: [{ content: { text: "Mapped prompt" } }] },
    });
    expect(gets).toBe(1);
    expect(receivedArguments).toEqual({ code: "selected code" });
    f.settings.set(f.target, 2, { ...f.server, promptCommands: { "review-code": "different" } });
    expect(selected.current()).toBe(false);
    expect(await selected.invoke({ arguments: {}, authorizeInvocation: () => true })).toEqual({
      status: "denied",
    });
    expect(gets).toBe(1);
    f.settings.set(f.target, 3, { ...f.server, enabled: false });
    await f.runtime.reconcile();
    expect(f.runtime.status(f.target.profileId)[0]?.status).toBe("disconnected");
  } finally {
    await f.close();
  }
}, 6000);

it("subscribe-only connections listen without browsing and retire when disabled", async () => {
  const f = await configured(listed, { resources: { subscribe: true }, prompts: {} });
  try {
    await f.runtime.connect(f.target.profileId, "peer", new AbortController().signal);
    expect(f.peer.messages.map((message) => (message as ControlObject)["method"])).toEqual([
      "server/discover",
      "resources/list",
      "prompts/list",
      "subscriptions/listen",
    ]);
    expect((f.peer.messages.at(-1) as ControlObject)["params"]).toMatchObject({
      notifications: { resourceSubscriptions: ["file:///project/readme.txt"] },
    });
    expect(f.peer.listeners).toBe(1);
    f.settings.set(f.target, 1, { ...f.server, enabled: false });
    await f.runtime.reconcile();
    await f.peer.waitForListeners(0);
    expect(f.runtime.status(f.target.profileId)[0]?.status).toBe("disconnected");
  } finally {
    await f.close();
  }
}, 6000);
