import { version } from "../../../../packages/runtime/src/package-version.ts";
import { makePluginFixtureWritable } from "../../../helpers/plugin-activation.ts";
import { createHash } from "node:crypto";
import { executionFrom, object } from "../../../helpers/service-provider-rpc.ts";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { eventually } from "../../../helpers/eventually.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../../../packages/runtime/src/service/application.ts";

let sequence = 0;
async function rpc(
  client: PrivateLocalConnection,
  method: string,
  params: ControlObject,
): Promise<unknown> {
  const result = parseRpcEnvelope(
    await client.sendFrame(encodeRpcRequest(method, `mcp-test-${++sequence}`, params)),
  );
  if (result.kind !== "response" || "error" in result)
    throw new Error(`runtime request refused: ${method}`);
  return result.result;
}
function providerResponse(tool: string | undefined): Response {
  const item: ControlObject = tool
    ? {
        type: "function_call",
        id: "mcp-item",
        call_id: "mcp-call",
        name: tool,
        arguments: "{}",
      }
    : {
        type: "message",
        id: "final-item",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "MCP reply received.", annotations: [] }],
      };
  const events: (ControlObject & { readonly type: string })[] = [
    { type: "response.output_item.added", output_index: 0, response_id: "fixture-response", item },
  ];
  if (tool)
    events.push({
      type: "response.function_call_arguments.done",
      response_id: "fixture-response",
      output_index: 0,
      item_id: "mcp-item",
      arguments: "{}",
    });
  events.push(
    { type: "response.output_item.done", response_id: "fixture-response", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "fixture-response",
      response: { id: "fixture-response", status: "completed", output: [item] },
    },
  );
  return new Response(
    events.map((event) => `event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("configured stdio MCP preserves command and tool approval without a model-scope deadlock", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-connect-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const marker = join(workspaceDirectory, "server-starts.txt");
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  const decisions: Promise<unknown>[] = [];
  let unsubscribe: (() => void) | undefined;
  let commandDecision = "deny";
  let commandPrompts = 0;
  let toolPrompts = 0;
  const requests: ControlObject[] = [];
  let finishTerminal!: (value: ControlObject) => void;
  const terminal = new Promise<ControlObject>((resolve) => {
    finishTerminal = resolve;
  });
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      commandPolicy: {
        grants: [
          { id: "fixture-node", executable: realpathSync(process.execPath), directory: "." },
        ],
        limits: { deadlineMs: 8000 },
      },
      provider: {
        label: "Synthetic",
        credentialReference: "fixture-credential",
        modelReference: "fixture-model",
        selection: {
          accountId: "fixture-account",
          apiKey: "synthetic-model-key",
          model: "fixture-model",
        },
        fetcher: async (_url, init) => {
          if (typeof init?.body !== "string")
            throw new Error("provider request body is not JSON text");
          const body = object(JSON.parse(init.body));
          requests.push(body);
          if (requests.length === 1) {
            const tools = body["tools"];
            if (!Array.isArray(tools)) throw new Error("missing tool declarations");
            const selected = tools
              .map(object)
              .find((tool) => typeof tool["name"] === "string" && tool["name"].startsWith("mcp_"));
            if (!selected || typeof selected["name"] !== "string")
              throw new Error("configured MCP tool is absent");
            return providerResponse(selected["name"]);
          }
          expect(JSON.stringify(body["input"])).toContain("2025-11-25");
          return providerResponse(undefined);
        },
      },
    });
    const connect = async (principal: "user" | "model" | "plugin") => {
      if (!application) throw new Error("application unavailable");
      const client = await connectPrivateLocalService({
        socketPath: application.socketPath,
        credentialPath: application.credentialPaths[principal],
      });
      clients.push(client);
      return client;
    };
    const user = await connect("user");
    const peer = createRemoteProfilePeer(user);
    const initial = object(await rpc(user, "client.runtime.open", {}));
    const profileId = executionFrom(initial)["profileId"];
    if (typeof profileId !== "string")
      throw new Error("active conversation profile is unavailable");
    unsubscribe = user.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification") return;
      const value = object(notice.params);
      if (notice.method === "runtime.session.terminal" && value["submissionId"] === "mcp-model")
        finishTerminal(value);
      if (notice.method === "runtime.command.approval.pending") {
        commandPrompts++;
        const target = {
          approvalId: value["approvalId"],
          callId: value["callId"],
          execution: value["execution"],
          binding: object(value["bindings"])["decision"],
        };
        const decision = rpc(user, "client.command.approval.decide", {
          target,
          decision: commandDecision,
        });
        void decision.catch(() => {});
        decisions.push(decision);
      } else if (notice.method === "runtime.mcp.approval.pending") {
        toolPrompts++;
        const decision = rpc(user, "client.mcp.approval.decide", {
          approval: value,
          decision: "allow-once",
        });
        void decision.catch(() => {});
        decisions.push(decision);
      }
    });
    const server = {
      id: "controlled",
      name: "Owned fixture",
      enabled: true,
      transport: {
        kind: "stdio" as const,
        command: realpathSync(process.execPath),
        argv: [fixture, "2025-11-25", marker],
      },
    };
    await peer.selectProviderBinding(profileId, "fixture-credential", "fixture-model");
    const artifactPath = fileURLToPath(
      new URL(`../../../../.cache/catalog/sypi-goal-${version()}.tgz`, import.meta.url),
    );
    const sha256 = `sha256:${createHash("sha256").update(readFileSync(artifactPath)).digest("hex")}`;
    const withoutMcp = object(await rpc(user, "client.plugins.review", { artifactPath, sha256 }));
    expect(object(withoutMcp["requestImpact"])["status"]).toBe("estimated");
    expect(await peer.setMcpSettings(profileId, "profile", 0, server)).toEqual({
      status: "updated",
      revision: 1,
    });
    expect(existsSync(marker)).toBe(false);
    expect(await peer.listMcpConnections(profileId)).toMatchObject([
      { status: "disconnected", tools: 0 },
    ]);
    let refused = false;
    const denied = peer.connectMcpServer(profileId, server.id).catch(() => {
      refused = true;
    });
    // A command approval that deadlocks its own connection's Connect would hang here.
    await denied;
    expect(refused).toBe(true);
    expect(commandPrompts).toBe(1);
    expect(existsSync(marker)).toBe(false);
    expect(requests).toEqual([]);
    commandDecision = "allow-once";
    expect(await peer.connectMcpServer(profileId, server.id)).toMatchObject([
      { status: "connected", tools: 1 },
    ]);
    expect(readFileSync(marker, "utf8")).toBe("started\n");
    expect(commandPrompts).toBe(2);
    expect(toolPrompts).toBe(0);
    expect(requests).toEqual([]);
    const withMcp = object(await rpc(user, "client.plugins.review", { artifactPath, sha256 }));
    expect(object(withMcp["requestImpact"])["status"]).toBe("unobservable");

    for (const principal of ["model", "plugin"] as const) {
      const untrustedClient = await connect(principal);
      for (const operation of ["list", "connect", "disconnect", "refresh"]) {
        const result = parseRpcEnvelope(
          await untrustedClient.sendFrame(
            encodeRpcRequest(`client.mcp.connection.${operation}`, `${principal}-${operation}`, {
              profileId,
              serverId: server.id,
            }),
          ),
        );
        expect(result).toMatchObject({ kind: "response", error: { code: -32001 } });
      }
    }
    const other = await peer.createProfile("Isolated MCP");
    if (other.status !== "created") throw new Error("other profile creation failed");
    expect(await peer.listMcpConnections(other.profile.id)).toEqual([]);
    await peer.selectProfile(profileId);
    const opened = object(await rpc(user, "client.runtime.open", {}));
    const submitted = object(
      await rpc(user, "client.session.submit", {
        sequenceId: "mcp-model",
        selectionRevision: opened["selectionRevision"],
        payload: { text: "Call the configured MCP tool and report its result." },
      }),
    );
    expect(submitted["status"]).toBe("admitted");
    expect(await terminal).toMatchObject({ status: "completed", text: "MCP reply received." });
    expect(requests).toHaveLength(2);
    expect(toolPrompts).toBe(1);
    expect(await peer.listMcpConnections(profileId)).toMatchObject([
      { status: "connected", tools: 1 },
    ]);
    expect(await peer.disconnectMcpServer(profileId, server.id)).toMatchObject([
      // A shared server stays warm for the idle window, so its command is still running.
      { status: "disconnected", commandOutcome: "running", tools: 0 },
    ]);
    await expect(
      rpc(user, "client.plugins.approve", { reviewId: withMcp["reviewId"] }),
    ).rejects.toThrow(Error);
    expect(object(await rpc(user, "client.plugins.list", {}))["packages"]).toEqual([]);
    const afterMcp = object(await rpc(user, "client.plugins.review", { artifactPath, sha256 }));
    expect(object(afterMcp["requestImpact"])["status"]).toBe("estimated");

    await Promise.all(decisions);
  } finally {
    unsubscribe?.();
    await application?.close();
    for (const client of clients) await client.close();
    makePluginFixtureWritable(root);
    rmSync(root, { recursive: true, force: true });
  }
});

it("explicit anonymous loopback MCP connection stays profile scoped and saving never sends traffic", async () => {
  const fixture = await httpRevisionFixture("2025-11-25");
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-http-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const peer = createRemoteProfilePeer(client);
    const created = await peer.createProfile("Loopback MCP");
    if (created.status !== "created") throw new Error("profile creation failed");
    const id = created.profile.id;
    const server = {
      id: "local-http",
      name: "Local HTTP fixture",
      enabled: true,
      transport: { kind: "remote" as const, url: fixture.endpoint },
    };
    await peer.setMcpSettings(id, "profile", 0, server);
    expect(fixture.messages).toEqual([]);
    expect(await peer.connectMcpServer(id, server.id)).toMatchObject([
      { status: "connected", tools: 1 },
    ]);
    expect(fixture.messages.map((message) => object(message)["method"])).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
    await peer.setMcpSettings(id, "profile", 1, { ...server, enabled: false });
    expect(await peer.listMcpConnections(id)).toMatchObject([{ status: "disconnected", tools: 0 }]);
    await expect(peer.connectMcpServer(id, server.id)).rejects.toThrow(Error);
    await peer.setMcpSettings(id, "profile", 2, {
      ...server,
      transport: { kind: "remote", url: "https://example.invalid/mcp" },
    });
    await expect(peer.connectMcpServer(id, server.id)).rejects.toThrow(Error);
    expect(fixture.messages.map((message) => object(message)["method"])).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
  } finally {
    await application?.close();
    await client?.close();
    await fixture.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("MCP disconnect reports interrupted command effects without replaying on reenable", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-interruption-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const marker = join(workspaceDirectory, "server-starts.txt");
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  let unsubscribe: (() => void) | undefined;
  const decisions: Promise<unknown>[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      commandPolicy: { limits: { deadlineMs: 4000 } },
    });
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const user = clients[0];
    const control = clients[1];
    if (!user || !control) throw new Error("private fixture clients are unavailable");
    const peer = createRemoteProfilePeer(user);
    const created = await peer.createProfile("Accountless MCP control");
    if (created.status !== "created") throw new Error("profile creation failed");
    const id = created.profile.id;
    unsubscribe = user.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
        return;
      const value = object(notice.params);
      const target = {
        approvalId: value["approvalId"],
        callId: value["callId"],
        execution: value["execution"],
        binding: object(value["bindings"])["decision"],
      };
      const pending = rpc(control, "client.command.approval.decide", {
        target,
        decision: "allow-once",
      });
      void pending.catch(() => {});
      decisions.push(pending);
    });
    const server = {
      id: "persistent-peer",
      name: "Controlled ignored EOF",
      enabled: true,
      transport: {
        kind: "stdio" as const,
        command: realpathSync(process.execPath),
        argv: [fixture, "2025-11-25", marker, "ignore-eof"],
      },
    };
    await peer.setMcpSettings(id, "profile", 0, server);
    expect(await peer.connectMcpServer(id, server.id)).toMatchObject([
      { status: "connected", commandOutcome: "running", tools: 1 },
    ]);
    expect(await peer.disconnectMcpServer(id, server.id)).toMatchObject([
      { status: "disconnected", commandOutcome: "running", tools: 0 },
    ]);
    await peer.setMcpSettings(id, "profile", 1, { ...server, enabled: false });
    await peer.setMcpSettings(id, "profile", 2, server);
    expect(await peer.listMcpConnections(id)).toMatchObject([
      { status: "disconnected", commandOutcome: "unknown" },
    ]);
    expect(readFileSync(marker, "utf8")).toBe("started\n");
    await Promise.all(decisions);
  } finally {
    unsubscribe?.();
    await application?.close();
    for (const client of clients) await client.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("canceling a pending MCP command keeps another profile connected", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-pending-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  const marker = join(workspaceDirectory, "server-starts.txt");
  let application: PrivateRuntimeApplication | undefined;
  let client: PrivateLocalConnection | undefined;
  let unsubscribe: (() => void) | undefined;
  let holdProfile = "";
  let waiting!: () => void;
  const approvalPending = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const decisions: Promise<unknown>[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      commandPolicy: { limits: { deadlineMs: 5000 } },
    });
    client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    const user = client;
    const peer = createRemoteProfilePeer(user);
    const first = await peer.createProfile("Connected owner");
    const second = await peer.createProfile("Pending owner");
    if (first.status !== "created" || second.status !== "created")
      throw new Error("profile creation failed");
    const server = {
      id: "same-id",
      name: "Owned fixture",
      enabled: true,
      transport: {
        kind: "stdio" as const,
        command: realpathSync(process.execPath),
        argv: [fixture, "2025-11-25", marker],
      },
    };
    await peer.setMcpSettings(first.profile.id, "profile", 0, server);
    await peer.setMcpSettings(second.profile.id, "profile", 1, server);
    unsubscribe = user.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
        return;
      const value = object(notice.params);
      if (object(value["execution"])["profileId"] === holdProfile) {
        waiting();
        return;
      }
      const target = {
        approvalId: value["approvalId"],
        callId: value["callId"],
        execution: value["execution"],
        binding: object(value["bindings"])["decision"],
      };
      const decision = rpc(user, "client.command.approval.decide", {
        target,
        decision: "allow-once",
      });
      void decision.catch(() => {});
      decisions.push(decision);
    });
    expect(await peer.connectMcpServer(first.profile.id, server.id)).toMatchObject([
      { status: "connected", tools: 1 },
    ]);
    holdProfile = second.profile.id;
    const connecting = peer.connectMcpServer(second.profile.id, server.id);
    void connecting.catch(() => {});
    await approvalPending;
    expect(await peer.disconnectMcpServer(second.profile.id, server.id)).toMatchObject([
      { status: "disconnected", commandOutcome: "not-started", tools: 0 },
    ]);
    await expect(connecting).rejects.toThrow(Error);
    expect(await peer.listMcpConnections(first.profile.id)).toMatchObject([
      { status: "connected", commandOutcome: "running", tools: 1 },
    ]);
    expect(readFileSync(marker, "utf8")).toBe("started\n");
    await peer.disconnectMcpServer(first.profile.id, server.id);
    await Promise.all(decisions);
  } finally {
    unsubscribe?.();
    await application?.close();
    await client?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function pendingMcpFixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-owner-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  const marker = join(workspaceDirectory, "server-starts.txt");
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  let unsubscribe: (() => void) | undefined;
  const close = async () => {
    unsubscribe?.();
    await application?.close();
    for (const client of clients) await client.close();
    rmSync(root, { recursive: true, force: true });
  };
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const owner = clients[0];
    const observer = clients[1];
    if (!owner || !observer) throw new Error("private fixture clients are unavailable");
    const peer = createRemoteProfilePeer(owner);
    const other = createRemoteProfilePeer(observer);
    const profile = await peer.createProfile("Pending connection owner");
    if (profile.status !== "created") throw new Error("profile creation failed");
    const id = profile.profile.id;
    await peer.setMcpSettings(id, "profile", 0, {
      id: "waiting",
      name: "Waiting fixture",
      enabled: true,
      transport: {
        kind: "stdio",
        command: realpathSync(process.execPath),
        argv: [fixture, "2025-11-25", marker],
      },
    });
    let pendingApproval!: () => void;
    const waiting = new Promise<void>((resolve) => {
      pendingApproval = resolve;
    });
    unsubscribe = owner.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind === "notification" && notice.method === "runtime.command.approval.pending")
        pendingApproval();
    });
    const connecting = peer.connectMcpServer(id, "waiting");
    void connecting.catch(() => {});
    await waiting;
    return { application, owner, other, id, marker, connecting, close };
  } catch (error) {
    await close();
    throw error;
  }
}

it("pending MCP startup retires on client-close without launching a server", async () => {
  const fixture = await pendingMcpFixture();
  try {
    expect(existsSync(fixture.marker)).toBe(false);
    await fixture.owner.close();
    await eventually(async () =>
      expect(await fixture.other.listMcpConnections(fixture.id)).toMatchObject([
        { status: "disconnected", commandOutcome: "not-started", tools: 0 },
      ]),
    );
    await expect(fixture.connecting).rejects.toThrow(Error);
    expect(existsSync(fixture.marker)).toBe(false);
    await fixture.application.waitForActiveDispatches();
  } finally {
    await fixture.close();
  }
});

it("pending MCP startup retires on runtime-shutdown without launching a server", async () => {
  const fixture = await pendingMcpFixture();
  try {
    expect(existsSync(fixture.marker)).toBe(false);
    // A drain that waits on the unanswered approval would hang here.
    await fixture.application.waitForActiveDispatches();
    await expect(fixture.connecting).rejects.toThrow(Error);
    await expect(fixture.other.listMcpConnections(fixture.id)).rejects.toThrow(Error);
    expect(existsSync(fixture.marker)).toBe(false);
  } finally {
    await fixture.close();
  }
});

it("a connected stdio MCP server outlives the command time limit and still stops", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-long-lived-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const fixture = fileURLToPath(new URL("../../../fixtures/mcp-revisions.mjs", import.meta.url));
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  try {
    application = await startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      commandPolicy: { limits: { deadlineMs: 1000 } },
    });
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const [user, control] = clients;
    if (!user || !control) throw new Error("private fixture clients are unavailable");
    const peer = createRemoteProfilePeer(user);
    const created = await peer.createProfile("Long-lived MCP");
    if (created.status !== "created") throw new Error("profile creation failed");
    const id = created.profile.id;
    user.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
        return;
      const value = object(notice.params);
      const target = {
        approvalId: value["approvalId"],
        callId: value["callId"],
        execution: value["execution"],
        binding: object(value["bindings"])["decision"],
      };
      void rpc(control, "client.command.approval.decide", {
        target,
        decision: "allow-once",
      }).catch(() => {});
    });
    await peer.setMcpSettings(id, "profile", 0, {
      id: "long-lived",
      name: "Long-lived peer",
      enabled: true,
      transport: {
        kind: "stdio",
        command: realpathSync(process.execPath),
        argv: [fixture, "2025-11-25", join(workspaceDirectory, "starts.txt"), "ignore-eof"],
      },
    });
    // The deadline timer must be a controllable one; the clock still runs for everything else.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    await peer.connectMcpServer(id, "long-lived");
    // Past the time limit, which a connected server is not held to.
    await vi.advanceTimersByTimeAsync(1000);
    // Only a live server can answer: an expired limit has already signalled it by now.
    expect(await peer.refreshMcpTools(id, "long-lived")).toMatchObject([
      { status: "connected", commandOutcome: "running", tools: 1 },
    ]);
    // Disconnect resolves only once the server's process group is gone.
    expect(await peer.disconnectMcpServer(id, "long-lived")).toMatchObject([
      { status: "disconnected" },
    ]);
  } finally {
    await application?.close();
    for (const client of clients) await client.close();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

// "fragile" dies on any request before `initialize`, "both" speaks either protocol and "modern"
// only answers `server/discover`; one line in `starts` per launch.
const PEER = `
const fs = require("node:fs");
const [mode, starts] = process.argv.slice(2);
fs.appendFileSync(starts, "started\\n");
let initialized = false;
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\\n");
  if (mode === "fragile" && !initialized && method !== "initialize") process.exit(1);
  if (id === undefined) return;
  if (method === "initialize" && mode !== "modern") {
    initialized = true;
    send({ result: { protocolVersion: "2025-11-25", serverInfo: { name: "o", version: "1" }, capabilities: { tools: {} } } });
  } else if (method === "server/discover" && mode !== "fragile")
    send({ result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } });
  else if (method === "tools/list")
    send({ result: initialized ? { tools: [] } : { resultType: "complete", tools: [] } });
  else send({ error: { code: -32601, message: "Method not found" } });
});
`;

it.each([
  ["fragile", "2025-11-25"],
  ["both", "2025-11-25"],
  ["modern", "2026-07-28"],
])("launches and asks once for a %s stdio server", async (mode, protocolVersion) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-one-launch-"));
  const workspaceDirectory = join(root, "workspace");
  const stateDirectory = join(root, "state");
  mkdirSync(workspaceDirectory);
  mkdirSync(stateDirectory, { mode: 0o700 });
  const script = join(root, "server.cjs");
  writeFileSync(script, PEER);
  const starts = join(workspaceDirectory, "starts.txt");
  let application: PrivateRuntimeApplication | undefined;
  const clients: PrivateLocalConnection[] = [];
  let prompts = 0;
  try {
    application = await startPrivateRuntimeApplication({ stateDirectory, workspaceDirectory });
    for (let index = 0; index < 2; index++)
      clients.push(
        await connectPrivateLocalService({
          socketPath: application.socketPath,
          credentialPath: application.credentialPaths.user,
        }),
      );
    const [user, control] = clients;
    if (!user || !control) throw new Error("private fixture clients are unavailable");
    const peer = createRemoteProfilePeer(user);
    const created = await peer.createProfile("One launch");
    if (created.status !== "created") throw new Error("profile creation failed");
    const id = created.profile.id;
    user.onFrame((frame) => {
      const notice = parseRpcEnvelope(frame);
      if (notice.kind !== "notification" || notice.method !== "runtime.command.approval.pending")
        return;
      prompts++;
      const value = object(notice.params);
      const target = {
        approvalId: value["approvalId"],
        callId: value["callId"],
        execution: value["execution"],
        binding: object(value["bindings"])["decision"],
      };
      void rpc(control, "client.command.approval.decide", {
        target,
        decision: "allow-once",
      }).catch(() => {});
    });
    await peer.setMcpSettings(id, "profile", 0, {
      id: "peer",
      name: "Peer",
      enabled: true,
      transport: {
        kind: "stdio",
        command: realpathSync(process.execPath),
        argv: [script, mode, starts],
      },
    });
    expect(await peer.connectMcpServer(id, "peer")).toMatchObject([
      { status: "connected", protocolVersion },
    ]);
    expect(readFileSync(starts, "utf8")).toBe("started\n");
    expect(prompts).toBe(1);
  } finally {
    await application?.close();
    for (const client of clients) await client.close();
    rmSync(root, { recursive: true, force: true });
  }
});
