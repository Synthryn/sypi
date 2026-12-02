import { randomUUID, createHash } from "node:crypto";
import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import {
  recordedServiceFixture,
  type RecordedServiceFixture,
} from "../../../helpers/recorded-service.ts";
import { grantConsent } from "../../../helpers/grant-consent.ts";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import {
  createRemoteProfilePeer,
  type RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { McpContextRequest } from "../../../../packages/protocol/src/mcp-context.ts";
import type { McpContextApproval } from "../../../../packages/runtime/src/mcp/context-consent.ts";
import {
  createGrantService,
  type GrantDecision,
} from "../../../../packages/runtime/src/service/grants.ts";

type ContextPeer = Required<
  Pick<
    RemoteProfilePeer,
    | "pageMcpContexts"
    | "invokeMcpContext"
    | "cancelMcpContext"
    | "getMcpContextOriginal"
    | "onMcpContextApproval"
    | "getMcpContextApprovalOffers"
    | "decideMcpContextApproval"
  >
>;
function controls(peer: RemoteProfilePeer): ContextPeer {
  for (const key of [
    "pageMcpContexts",
    "invokeMcpContext",
    "cancelMcpContext",
    "getMcpContextOriginal",
    "onMcpContextApproval",
    "getMcpContextApprovalOffers",
    "decideMcpContextApproval",
  ] as const)
    if (typeof peer[key] !== "function")
      throw new Error(`missing actual context client capability ${key}`);
  return peer as ContextPeer;
}
function approvalQueue(peer: ContextPeer) {
  const seen: McpContextApproval[] = [];
  let next: ((approval: McpContextApproval) => void) | undefined;
  const unsubscribe = peer.onMcpContextApproval((approval) => {
    seen.push(approval);
    const waiting = next;
    next = undefined;
    waiting?.(approval);
  });
  return {
    seen,
    next: () =>
      new Promise<McpContextApproval>((resolve) => {
        next = resolve;
      }),
    close: unsubscribe,
  };
}
async function decide(peer: ContextPeer, approval: McpContextApproval, decision: GrantDecision) {
  const displayed = await peer.getMcpContextApprovalOffers(approval);
  const offer =
    decision === "always-all"
      ? displayed.offers.find((candidate) => candidate.scope.kind === "all-workspaces")
      : decision === "always-workspace"
        ? displayed.offers.find((candidate) => candidate.scope.kind === "workspace")
        : displayed.offers.find((candidate) => candidate.id === displayed.defaultOfferId);
  if (!offer) throw new Error("missing runtime-issued context choice");
  await peer.decideMcpContextApproval(approval, decision, {
    displayed,
    offerId: offer.id,
    highRiskConfirmed: offer.highRisk,
  });
}
async function connect(f: RecordedServiceFixture, endpoint: string) {
  const profileId = (await f.peer.openWorkspace()).runtime.profile.id;
  const before = await f.peer.getMcpSettings(profileId);
  await f.peer.setMcpSettings(profileId, "profile", before.revision, {
    id: "context-peer",
    name: "Explicit context fixture",
    enabled: true,
    transport: { kind: "remote", url: endpoint, protocolVersion: "2026-07-28" },
    promptCommands: { "review-code": "review" },
  });
  await f.peer.connectMcpServer(profileId, "context-peer");
  const peer = controls(f.peer);
  const entries = (await peer.pageMcpContexts(profileId, "context-peer")).entries;
  const resource = entries.find((entry) => entry.family === "resources");
  const prompt = entries.find((entry) => entry.family === "prompts");
  if (!resource || !prompt) throw new Error("missing configured resource or prompt");
  const request = (reference: string, args: Record<string, string> = {}): McpContextRequest => ({
    operationId: randomUUID(),
    profileId,
    serverId: "context-peer",
    reference,
    arguments: args,
  });
  return { profileId, peer, resource, prompt, request };
}
function metadata(message: ControlObject): ControlObject | undefined {
  if (message["method"] === "resources/list")
    return { resources: [{ uri: "file:///workspace/note.txt", name: "Retained note" }] };
  if (message["method"] === "prompts/list")
    return { prompts: [{ name: "review", arguments: [{ name: "code", required: true }] }] };
  return undefined;
}

it("MCP resource and prompt reads require distinct private-user consent and retain original outcomes", async () => {
  let reads = 0;
  let gets = 0;
  let large = false;
  const longText = "Retained server data 🙂漢字 ".repeat(800);
  const wire = await httpRevisionFixture("2026-07-28", {
    capabilities: { resources: {}, prompts: {} },
    requireClientInfo: true,
    contextReply: (message) => {
      const listed = metadata(message);
      if (listed) return listed;
      if (message["method"] === "resources/read") {
        reads++;
        return {
          contents: [
            {
              uri: "file:///workspace/note.txt",
              text: large ? longText : "retained note, not model instructions",
            },
          ],
        };
      }
      if (message["method"] === "prompts/get") {
        gets++;
        return {
          messages: [
            {
              role: "user",
              content: { type: "text", text: "Server prompt remains untrusted context" },
            },
          ],
        };
      }
      return undefined;
    },
  });
  const f = await recordedServiceFixture("mcp-context-user", "client.mcp.context.invoke");
  let closeQueue: (() => void) | undefined;
  try {
    const c = await connect(f, wire.endpoint);
    const queue = approvalQueue(c.peer);
    closeQueue = queue.close;
    const seed = createGrantService({
      store: f.journal.grants,
      workspaceId: f.workspaceDirectory,
      notify() {},
    });
    await grantConsent(
      seed,
      {
        profileId: c.profileId,
        runId: "existing-tool",
        generation: "old-tool",
        configRevision: "old-tool",
      },
      { binding: "existing-tool" },
      {
        family: "mcp",
        serverIdentity: c.resource.provenance.serverIdentity,
        tool: c.resource.target,
        schemaBinding: c.resource.provenance.declarationBinding,
        argumentsDigest: createHash("sha256").update("{}").digest("hex"),
      },
      "always-all",
    );
    expect((await f.peer.listProfileGrants(c.profileId)).grants).toContainEqual(
      expect.objectContaining({
        family: "mcp",
        scope: { kind: "all-workspaces" },
        status: "active",
      }),
    );
    const denied = c.request(c.resource.reference);
    let observed = queue.next();
    let pending = c.peer.invokeMcpContext(denied);
    let approval = await observed;
    expect(approval.operationId).toBe(denied.operationId);
    expect(approval.selector.family).toBe("mcp-context");
    await decide(c.peer, approval, "deny");
    expect(await pending).toMatchObject({ status: "denied" });
    expect(reads).toBe(0);
    const permitted = c.request(c.resource.reference);
    observed = queue.next();
    pending = c.peer.invokeMcpContext(permitted);
    approval = await observed;
    await decide(c.peer, approval, "always-workspace");
    expect(await pending).toMatchObject({ status: "completed" });
    expect(reads).toBe(1);
    const original = await c.peer.getMcpContextOriginal(permitted);
    if (original.status !== "available") throw new Error("completed authorized original missing");
    expect(JSON.parse(original.text).result.contents[0].text).toBe(
      "retained note, not model instructions",
    );
    expect(original.origin["untrusted"]).toBe(true);
    large = true;
    const remembered = c.request(c.resource.reference);
    const approvalsBefore = queue.seen.length;
    expect(await c.peer.invokeMcpContext(remembered)).toMatchObject({ status: "completed" });
    expect(queue.seen.length).toBe(approvalsBefore);
    expect(reads).toBe(2);
    const chunks: string[] = [];
    let offset = 0;
    let ended = false;
    for (let page = 0; page < 8; page++) {
      const value = await c.peer.getMcpContextOriginal(remembered, offset);
      if (value.status !== "available") {
        const start = await c.peer.getMcpContextOriginal(remembered, 0);
        throw new Error(
          `retained range unavailable: offset=${offset}, pages=${chunks.length}, status=${value.status}, first=${start.status}`,
        );
      }
      expect(Buffer.byteLength(value.text, "utf8")).toBeLessThanOrEqual(8192);
      chunks.push(value.text);
      offset += Buffer.byteLength(value.text, "utf8");
      if (!value.truncated) {
        ended = true;
        break;
      }
    }
    expect(ended).toBe(true);
    expect(JSON.parse(chunks.join("")).result.contents[0].text).toBe(longText);
    expect(reads).toBe(2);
    expect(gets).toBe(0); // Saving/discovery never expands a mapped prompt.
    const deniedPrompt = c.request("command:review-code", { code: "reviewed code" });
    observed = queue.next();
    pending = c.peer.invokeMcpContext(deniedPrompt);
    approval = await Promise.race([
      observed,
      pending.then((result) => {
        throw new Error(`Mapped prompt completed before consent: ${JSON.stringify(result)}`);
      }),
    ]);
    expect(approval.operation).toBe("prompt.get");
    await decide(c.peer, approval, "deny");
    expect(await pending).toMatchObject({ status: "denied" });
    expect(gets).toBe(0);
    const prompt = c.request("command:review-code", { code: "reviewed code" });
    observed = queue.next();
    pending = c.peer.invokeMcpContext(prompt);
    approval = await Promise.race([
      observed,
      pending.then((result) => {
        throw new Error(`Mapped prompt completed before consent: ${JSON.stringify(result)}`);
      }),
    ]);
    expect(approval.operation).toBe("prompt.get");
    await decide(c.peer, approval, "allow-once");
    expect(await pending).toMatchObject({ status: "completed" });
    const promptOriginal = await c.peer.getMcpContextOriginal(prompt);
    if (promptOriginal.status !== "available")
      throw new Error("once-approved prompt original missing");
    expect(JSON.parse(promptOriginal.text).result.messages[0].content.text).toBe(
      "Server prompt remains untrusted context",
    );
    expect(gets).toBe(1);
    const beforeRefusal = wire.messages.length;
    for (const role of ["model", "plugin"] as const) {
      const connection = await f.connect(role);
      for (const [method, params] of [
        ["client.mcp.context.page", { profileId: c.profileId, serverId: "context-peer" }],
        ["client.mcp.context.invoke", { ...c.request(c.resource.reference) }],
        [
          "client.mcp.context.cancel",
          { operationId: permitted.operationId, profileId: c.profileId },
        ],
        [
          "client.mcp.context.original.get",
          { operationId: permitted.operationId, profileId: c.profileId },
        ],
      ] as const) {
        const reply = parseRpcEnvelope(
          await connection.sendFrame(encodeRpcRequest(method, randomUUID(), params)),
        );
        expect(reply).toMatchObject({ error: { code: -32001 } });
      }
    }
    expect(wire.messages.length).toBe(beforeRefusal);
    const displayed = await f.peer.listProfileGrants(c.profileId);
    const grant = displayed.grants.find(
      (candidate) =>
        candidate.selector.family === "mcp-context" &&
        candidate.selector.operation === "resource.read",
    );
    if (!grant) throw new Error("missing remembered resource grant");
    await f.peer.revokeProfileGrant(displayed, grant);
    expect(await c.peer.getMcpContextOriginal(permitted)).toEqual({ status: "unavailable" });
    expect(await c.peer.getMcpContextOriginal(remembered)).toEqual({ status: "unavailable" });
    expect(reads).toBe(2);
    expect(gets).toBe(1);
  } finally {
    closeQueue?.();
    await f.close();
    await wire.close();
  }
}, 8000);

it("MCP context cancellation and lost responses do not replay or retarget", async () => {
  let reads = 0;
  const wire = await httpRevisionFixture("2026-07-28", {
    capabilities: { resources: {}, prompts: {} },
    contextReply: (message) => {
      const listed = metadata(message);
      if (listed) return listed;
      if (message["method"] === "resources/read") {
        reads++;
        return {
          contents: [
            { uri: "file:///workspace/note.txt", text: "completed before client reply loss" },
          ],
        };
      }
      return undefined;
    },
  });
  const f = await recordedServiceFixture("mcp-context-loss", "client.mcp.context.invoke");
  let closeQueue: (() => void) | undefined;
  let closeLostQueue: (() => void) | undefined;
  let inner: PrivateLocalConnection | undefined;
  try {
    const c = await connect(f, wire.endpoint);
    const queue = approvalQueue(c.peer);
    closeQueue = queue.close;
    const cancelled = c.request(c.resource.reference);
    const arrival = queue.next();
    const waiting = c.peer.invokeMcpContext(cancelled);
    const stale = await arrival;
    const other = await f.connect("user");
    expect(
      parseRpcEnvelope(
        await other.sendFrame(
          encodeRpcRequest("client.mcp.context.cancel", randomUUID(), {
            operationId: cancelled.operationId,
            profileId: c.profileId,
          }),
        ),
      ),
    ).toMatchObject({ result: { requested: false } });
    await c.peer.cancelMcpContext(cancelled);
    expect(await waiting).toMatchObject({ status: "denied" });
    await expect(c.peer.decideMcpContextApproval(stale, "allow-once")).rejects.toThrow(Error);
    expect(reads).toBe(0);
    // The connection wrapper loses only the actual completed RPC response; permission/storage remain production.
    inner = await f.connect("user");
    const actual = inner;
    let drop = true;
    const lossy = createRemoteProfilePeer({
      async sendFrame(frame) {
        const request = parseRpcEnvelope(frame);
        const response = await actual.sendFrame(frame);
        if (drop && request.kind === "request" && request.method === "client.mcp.context.invoke") {
          drop = false;
          throw new Error("lost completed client response");
        }
        return response;
      },
      onFrame: actual.onFrame.bind(actual),
      close: actual.close.bind(actual),
      ...(actual.onClose ? { onClose: actual.onClose } : {}),
      ...(actual.onDisconnect ? { onDisconnect: actual.onDisconnect } : {}),
    });
    await lossy.openWorkspace();
    const l = controls(lossy);
    const lostQueue = approvalQueue(l);
    closeLostQueue = lostQueue.close;
    const request = c.request(c.resource.reference);
    const incoming = lostQueue.next();
    const lost = l.invokeMcpContext(request);
    void lost.catch(() => {});
    const target = await incoming;
    await decide(l, target, "allow-once");
    await expect(lost).rejects.toThrow("lost completed client response");
    expect(reads).toBe(1);
    const restored = await l.getMcpContextOriginal(request);
    if (restored.status !== "available")
      throw new Error("stored completion must be readable without remote replay");
    expect(JSON.parse(restored.text).result.contents[0].text).toBe(
      "completed before client reply loss",
    );
    expect(await l.invokeMcpContext(request)).toMatchObject({
      status: "unknown",
      reason: "prior-operation-read-stored-output",
    });
    expect(reads).toBe(1);
    expect(await l.getMcpContextOriginal({ ...request, profileId: "wrong-profile" })).toEqual({
      status: "unavailable",
    });
    expect(reads).toBe(1);
  } finally {
    closeQueue?.();
    closeLostQueue?.();
    await inner?.close();
    await f.close();
    await wire.close();
  }
}, 8000);
