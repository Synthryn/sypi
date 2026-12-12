import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { httpRevisionFixture } from "../fixtures/mcp-revisions.mjs";
import { notification } from "../helpers/service-provider-rpc.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../packages/client/src/local-connection.ts";
import { parseContextConsent } from "../../packages/client/src/context.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";
import { parseMcpApprovalPending } from "../../packages/client/src/remote-profile-peer/approval-wire.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import type { McpContextApproval } from "../../packages/runtime/src/mcp/context-consent.ts";
import type { GrantDecision } from "../../packages/runtime/src/service/grants.ts";
import {
  startPrivateRuntimeApplication,
  type PrivateRuntimeApplication,
} from "../../packages/runtime/src/service/application.ts";

// One assembled journey over public boundaries only: a local MCP server and a selected Skill
// feed a long session, the user approves compaction, originals are read back without running
// anything again, and one capability is removed while the session is recovered after restart.
const summaryPrompt = "Preserve the unique acceptance task and decisions.";
// Numbered so the reply fills the context without tripping the repetition guard (0a713cf87).
const longReply = Array.from({ length: 500 }, (_, n) => `Older fact ${n}. `).join("");
const skillText = "Check the lookup value against the notes before answering.";
const unusedSkillText = "Unused skill guidance that must never reach the model.";
const noteText = "Quarterly figure: 4242 units.";
const guideText = "Guide: prefer the lookup tool result.";
const resourceText = "Retained server resource, not model instructions.";

const skillDocument = (name: string, text: string) =>
  `---\nname: ${name}\ndescription: metadata stays out of the prompt\n---\n${text}\n`;
const toolName = (body: string) => {
  const tool = /"name":"(mcp_[A-Za-z0-9_-]+)"/u.exec(body)?.[1];
  assert(tool, "the connected MCP tool was not declared");
  return tool;
};
const outputOf = (body: string, callId: string) =>
  (JSON.parse(body) as { input: { call_id?: string; output?: string }[] }).input.find(
    (item) => item.call_id === callId && item.output !== undefined,
  )?.output ?? "";
function object(value: unknown): ControlObject {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), "expected object");
  return value as ControlObject;
}
const modelCalls = (...calls: readonly { name: string; callId: string; args: object }[]) =>
  stream(
    calls.map(({ name, callId, args }) => ({
      type: "function_call",
      id: `${callId}-item`,
      call_id: callId,
      name,
      arguments: JSON.stringify(args),
    })),
  );
const message = (text: string): Response =>
  stream([
    {
      type: "message",
      id: `${randomUUID()}-item`,
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ]);
function stream(output: readonly ControlObject[]): Response {
  const id = randomUUID();
  const events: ControlObject[] = [];
  for (const [index, item] of output.entries()) {
    events.push({ type: "response.output_item.added", response_id: id, output_index: index, item });
    if (item["type"] === "function_call")
      events.push({
        type: "response.function_call_arguments.done",
        response_id: id,
        output_index: index,
        item_id: item["id"],
        arguments: item["arguments"],
      });
    events.push({ type: "response.output_item.done", response_id: id, output_index: index, item });
  }
  events.push({
    type: "response.completed",
    response_id: id,
    response: { id, status: "completed", output },
  });
  return new Response(
    events
      .map((event) => `event: ${event["type"] as string}\ndata: ${JSON.stringify(event)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("external capabilities compose across compaction and recovery without re-execution or silent fallback", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-external-capabilities-"));
  const stateDirectory = join(root, "state");
  const workspaceDirectory = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  for (const directory of ["allowed", "skills/reader", "skills/unused"])
    mkdirSync(join(workspaceDirectory, directory), { recursive: true });
  writeFileSync(
    join(workspaceDirectory, "skills/reader/SKILL.md"),
    skillDocument("reader", skillText),
  );
  writeFileSync(join(workspaceDirectory, "skills/reader/guide.txt"), guideText);
  writeFileSync(
    join(workspaceDirectory, "skills/unused/SKILL.md"),
    skillDocument("unused", unusedSkillText),
  );
  const notes = join(workspaceDirectory, "allowed/notes.txt");
  writeFileSync(notes, noteText);

  const serverCalls: unknown[] = [];
  const wire = await httpRevisionFixture("2026-07-28", {
    capabilities: { tools: {}, resources: {}, prompts: {} },
    requireClientInfo: true,
    tools: () => [{ name: "lookup", inputSchema: { type: "object" } }],
    onToolCall: (request: ControlObject) => serverCalls.push(request),
    contextReply: (request: ControlObject) => {
      if (request["method"] === "resources/list")
        return { resources: [{ uri: "file:///workspace/note.txt", name: "Retained note" }] };
      if (request["method"] === "prompts/list")
        return {
          prompts: [
            { name: "review", arguments: [{ name: "code", required: true }] },
            { name: "unmapped", arguments: [] },
          ],
        };
      if (request["method"] === "prompts/get")
        return {
          messages: [{ role: "user", content: { type: "text", text: "Server prompt text." } }],
        };
      if (request["method"] === "resources/read")
        return { contents: [{ uri: "file:///workspace/note.txt", text: resourceText }] };
      return undefined;
    },
  });

  // Every model request is checked by the next scripted step, so an unexpected request (for
  // example a fallback after a blocked capability) fails the journey instead of passing silently.
  const requests: string[] = [];
  const script: ((body: string) => Response)[] = [];
  let sentinelRequests = 0;
  const start = () =>
    startPrivateRuntimeApplication({
      stateDirectory,
      workspaceDirectory,
      grants: [
        { id: "notes-read", directory: "allowed", operations: ["read"] },
        { id: "skills-read", directory: "skills", operations: ["read"] },
      ],
      provider: {
        label: "Scripted",
        credentialReference: "scripted-credential",
        modelReference: "scripted-model",
        toolDescriptions: {
          read: "Read a permitted file.",
          read_skill_resource: "Read a Skill file.",
        },
        selection: {
          accountId: "scripted-account",
          apiKey: "scripted-key",
          model: "scripted-model",
        },
        contextLimits: {
          contextWindow: 30000,
          maxInputTokens: null,
          maxOutputTokens: null,
          source: "journey limit",
        },
        fetcher: async (_url, init) => {
          assert(typeof init?.body === "string", "provider request must be JSON text");
          requests.push(init.body);
          const step = script.shift();
          assert(step, `unexpected provider request #${requests.length}`);
          return step(init.body);
        },
      },
      additionalProviders: [
        {
          label: "Sentinel",
          credentialReference: "sentinel-credential",
          modelReference: "sentinel-model",
          selection: { accountId: "sentinel-account", apiKey: "sentinel-key", model: "sentinel" },
          fetcher: async () => {
            sentinelRequests++;
            throw new Error("an unselected destination was used as a fallback");
          },
        },
      ],
    });

  const clients: PrivateLocalConnection[] = [];
  let application: PrivateRuntimeApplication | undefined;
  const connect = async () => {
    assert(application, "application is not running");
    const client = await connectPrivateLocalService({
      clientInstanceId: "journey-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    clients.push(client);
    return client;
  };
  let request = 0;
  const call = async (client: PrivateLocalConnection, method: string, params: ControlObject) => {
    const envelope = parseRpcEnvelope(
      await client.sendFrame(encodeRpcRequest(method, `journey-${++request}`, params)),
    );
    assert(envelope.kind === "response" && !("error" in envelope), `${method} was refused`);
    return object(envelope.result);
  };
  // Tool approvals are answered through the same peer calls a person's client would make.
  let mcpApprovals = 0;
  const mcpDecision: { value: GrantDecision } = { value: "allow-once" };
  const approveMcpTools = (client: PrivateLocalConnection) => {
    const owner = createRemoteProfilePeer(client);
    return client.onFrame((frame) => {
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind !== "notification" || envelope.method !== "runtime.mcp.approval.pending")
        return;
      mcpApprovals++;
      const approval = parseMcpApprovalPending(envelope.params);
      void (async () => {
        const displayed = await owner.getMcpApprovalOffers(approval);
        const offer = displayed.offers.find(
          (candidate) => candidate.id === displayed.defaultOfferId,
        );
        assert(offer, "the runtime issued no choice");
        await owner.decideMcpApproval(approval, mcpDecision.value, {
          displayed,
          offerId: offer.id,
          highRiskConfirmed: offer.highRisk,
        });
      })().catch(() => undefined);
    });
  };
  async function submit(client: PrivateLocalConnection, id: string, text: string) {
    const terminal = notification(
      client,
      "runtime.session.terminal",
      (notice) => object(notice.params)["submissionId"] === id,
    );
    const opened = await call(client, "client.runtime.open", {});
    const admitted = await call(client, "client.session.submit", {
      sequenceId: id,
      payload: { text },
      selectionRevision: opened["selectionRevision"],
    });
    assert.equal(admitted["status"], "admitted");
    return terminal;
  }

  try {
    application = await start();
    const user = await connect();
    const peer = createRemoteProfilePeer(user);
    const stopApproving = approveMcpTools(user);
    // A starter profile whose read consent is confirmed through the starter offer.
    const created = await peer.createProfile("External journey", "Review");
    assert.equal(created.status, "created");
    const profileId = created.profile.id;
    await peer.selectProfile(profileId);
    await peer.selectProviderBinding(profileId, "scripted-credential", "scripted-model");

    // Setup through public settings: starter consent for reads, one Skill, one MCP server.
    await peer.confirmStarter(await peer.getStarterOffer(profileId));
    await peer.openDraft(profileId);
    await peer.setSkillsSelection?.(profileId, ["reader"]);
    assert.equal((await peer.saveDraft(profileId)).status, "saved");
    const skillSettings = await peer.getSkillSettings?.(profileId, workspaceDirectory);
    assert.deepEqual(skillSettings?.effective.selectedSkillIds, ["reader"]);
    assert.deepEqual(wire.messages, []);
    await peer.setMcpSettings(profileId, "profile", 0, {
      id: "lookup-server",
      name: "Lookup fixture",
      enabled: true,
      transport: { kind: "remote", url: wire.endpoint, protocolVersion: "2026-07-28" },
      promptCommands: { "review-code": "review" },
    });
    assert.deepEqual(wire.messages, [], "saving settings must not contact the server");
    const [connected] = await peer.connectMcpServer(profileId, "lookup-server");
    assert.equal(connected?.status, "connected");
    assert.equal(connected?.tools, 1);

    const contexts = await peer.pageMcpContexts?.(profileId, "lookup-server");
    assert(contexts);
    const resource = contexts.entries.find((entry) => entry.family === "resources");
    assert(resource, "the server resource was not listed");
    const contextClient = (owner: typeof peer) => {
      const approvals: McpContextApproval[] = [];
      owner.onMcpContextApproval?.((approval) => approvals.push(approval));
      return async (
        reference: string,
        decision: GrantDecision | undefined,
        args: Record<string, string> = {},
      ) => {
        const target = {
          operationId: randomUUID(),
          profileId,
          serverId: "lookup-server",
          reference,
          arguments: args,
        };
        const seen = approvals.length;
        const pending = owner.invokeMcpContext?.(target);
        assert(pending);
        if (decision === undefined) return { target, outcome: await pending, prompted: false };
        const early = pending.then((outcome) => ({ outcome }));
        while (approvals.length === seen) {
          const settled = await Promise.race([
            early,
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 10)),
          ]);
          if (settled) return { target, outcome: settled.outcome, prompted: false };
        }
        const approval = approvals[seen];
        assert(approval);
        const displayed = await owner.getMcpContextApprovalOffers?.(approval);
        const offer =
          decision === "always-workspace"
            ? displayed?.offers.find((candidate) => candidate.scope.kind === "workspace")
            : displayed?.offers.find((candidate) => candidate.id === displayed.defaultOfferId);
        assert(displayed && offer, "the runtime issued no choice");
        await owner.decideMcpContextApproval?.(approval, decision, {
          displayed,
          offerId: offer.id,
          highRiskConfirmed: offer.highRisk,
        });
        return { target, outcome: await pending, prompted: true };
      };
    };
    const contextCall = contextClient(peer);
    const wireMethods = () => wire.messages.map((m) => object(m)["method"]);

    // Turn 1: Skill instructions and resources, an MCP tool call, and a file read.
    script.push(
      (body) => {
        assert(body.includes(skillText), "selected Skill instructions are absent");
        assert(!body.includes(unusedSkillText), "an unselected Skill reached the model");
        return modelCalls(
          { name: toolName(body), callId: "lookup-call", args: {} },
          {
            name: "read_skill_resource",
            callId: "guide-call",
            args: { skillId: "reader", path: "guide.txt" },
          },
          { name: "read", callId: "notes-call", args: { path: "allowed/notes.txt", range: null } },
        );
      },
      () => message(longReply),
    );
    const first = await submit(
      user,
      "turn-1",
      "Use the reader Skill, the lookup tool and the notes.",
    );
    assert.equal(object(first.params)["status"], "completed");
    assert.equal(requests.length, 2);
    assert.equal(serverCalls.length, 1);
    assert.equal(mcpApprovals, 1);
    assert(requests[1]?.includes(guideText) && requests[1].includes(noteText));
    assert(requests[1]?.includes("2026-07-28"), "MCP result missing from the continuation");
    // Sessions are keyed by their own id, not the profile's (3849ed939).
    const sessionId = object(object(first.params)["identity"])["sessionId"];
    assert(typeof sessionId === "string");
    const contributors = await peer.getSessionContributors(sessionId, "turn-1");
    assert.equal(contributors.status, "available");
    const kinds = new Set<string>(
      contributors.requests.flatMap((entry) => entry.contributors.map((c) => c.redacted.kind)),
    );
    for (const kind of ["selected-skill", "tool-definition", "tool-result", "user-message"])
      assert(kinds.has(kind), `request contributors lack ${kind}`);

    // Explicit MCP context: a resource needs its own consent and keeps a retained original;
    // only a prompt explicitly mapped to a command can run.
    const read = await contextCall(resource.reference, "always-workspace");
    assert.equal(read.outcome.status, "completed");
    const resourceOriginal = await peer.getMcpContextOriginal?.(read.target);
    assert(resourceOriginal?.status === "available");
    assert(resourceOriginal.text.includes(resourceText));
    assert.equal(resourceOriginal.origin["untrusted"], true);
    const promptReads = () => wireMethods().filter((method) => method === "prompts/get").length;
    const mapped = await contextCall("command:review-code", "allow-once", {
      code: "reviewed code",
    });
    assert.equal(mapped.outcome.status, "completed");
    assert.equal(promptReads(), 1);
    const unmapped = await contextCall("command:unmapped", undefined).then(
      (settled) => settled.outcome.status,
      () => "rejected",
    );
    assert.notEqual(unmapped, "completed", "a prompt without a command mapping ran");
    assert.equal(promptReads(), 1, "the unmapped prompt reached the server");
    assert(requests.every((body) => !body.includes(resourceText) && !body.includes("unmapped")));

    // Approved compaction: nothing is sent to the model until the user decides.
    await peer.setContextSettings(profileId, { updates: { warningThreshold: 1, summaryPrompt } });
    script.push(
      (body) => {
        assert(body.includes(summaryPrompt), "summary request lacks the configured prompt");
        return message("A concise task handoff.");
      },
      (body) => {
        assert(body.includes("A concise task handoff."), "the checkpoint is not in the request");
        assert(body.includes("Continue with this exact newest user message."));
        assert(!body.includes(longReply), "compacted history was resent");
        assert(body.includes(skillText), "Skill instructions were dropped by compaction");
        return message("Continued.");
      },
    );
    const consentPending = notification(user, "runtime.context.consent.pending");
    const second = submit(user, "turn-2", "Continue with this exact newest user message.");
    const consent = parseContextConsent((await consentPending).params);
    assert.equal(requests.length, 2, "a model request was sent before approval");
    await peer.decideContextConsent(consent.target, "once");
    assert.equal(object((await second).params)["status"], "completed");
    assert.equal(requests.length, 4);

    // Originals come back from retention; the file changed since, and nothing ran again.
    writeFileSync(notes, "Changed after the read; retention must not re-read it.");
    const notesOriginal = (await peer.getSessionOriginal?.("turn-1", "notes-call")) ?? {};
    assert.equal(notesOriginal["status"], "available");
    const range = await peer.getSessionOriginalRange?.("turn-1", "notes-call", 0, 8192);
    assert(range?.["status"] === "available");
    const base64 = range["base64"];
    assert(typeof base64 === "string");
    assert(Buffer.from(base64, "base64").toString().includes(noteText));
    assert((await peer.getMcpContextOriginal?.(read.target))?.status === "available");
    assert.equal(requests.length, 4);
    assert.equal(serverCalls.length, 1);

    // Recovery: restart the runtime, then withdraw read authority before continuing.
    stopApproving();
    for (const client of clients.splice(0)) await client.close();
    await application.close();
    application = await start();
    const recovered = await connect();
    const peer2 = createRemoteProfilePeer(recovered);
    const stopApproving2 = approveMcpTools(recovered);
    await peer2.selectProfile(profileId);
    assert.deepEqual(
      (await peer2.listMcpConnections(profileId)).map((connection) => connection.status),
      ["disconnected"],
      "a recovered runtime must not silently reconnect an external server",
    );
    const [reconnected] = await peer2.connectMcpServer(profileId, "lookup-server");
    assert.equal(reconnected?.status, "connected");
    // Withdraw only the remembered MCP resource grant: the retained resource original is
    // blocked, a new read must ask again (and is declined), and nothing else loses authority.
    const grants = await peer2.listProfileGrants(profileId);
    const resourceGrant = grants.grants.find(
      (grant) => grant.selector.family === "mcp-context" && grant.status === "active",
    );
    assert(resourceGrant, "the remembered resource grant was not listed");
    await peer2.revokeProfileGrant(grants, resourceGrant);
    assert.equal((await peer2.getMcpContextOriginal?.(read.target))?.status, "unavailable");
    const resourceReads = wireMethods().filter((method) => method === "resources/read").length;
    const recoveredContext = contextClient(peer2);
    // A pre-restart reference is not trusted by the new runtime; it must be rediscovered.
    const stale = await recoveredContext(resource.reference, undefined);
    assert.deepEqual(
      [stale.outcome.status, "reason" in stale.outcome && stale.outcome.reason],
      ["unavailable", "stale-source-refresh-required"],
    );
    const rediscovered = (await peer2.pageMcpContexts?.(profileId, "lookup-server"))?.entries.find(
      (entry) => entry.family === "resources",
    );
    assert(rediscovered, "the resource was not rediscovered");
    const redo = await recoveredContext(rediscovered.reference, "deny");
    assert.equal(redo.prompted, true, JSON.stringify(redo.outcome));
    assert.equal(redo.outcome.status, "denied");
    assert.equal(
      wireMethods().filter((method) => method === "resources/read").length,
      resourceReads,
    );
    assert.equal(
      (await peer2.getSessionOriginal?.("turn-1", "notes-call"))?.["status"],
      "available",
    );
    assert.equal((await peer2.getSessionContributors(sessionId, "turn-1")).status, "available");

    // The recovered session keeps its checkpoint. The user declines the tool call: the server is
    // not contacted, yet the read in the same round still runs and the model gets one coherent
    // continuation.
    mcpDecision.value = "deny";
    script.push(
      (body) => {
        assert(body.includes("A concise task handoff."), "the checkpoint did not survive restart");
        assert(!body.includes(longReply), "compacted history was resent after restart");
        return modelCalls(
          { name: toolName(body), callId: "lookup-call-2", args: {} },
          {
            name: "read",
            callId: "notes-call-2",
            args: { path: "allowed/notes.txt", range: null },
          },
        );
      },
      (body) => {
        assert(!outputOf(body, "lookup-call-2").includes("2026-07-28"));
        assert(outputOf(body, "notes-call-2").includes("Changed after the read"));
        return message("Notes read; the lookup was declined.");
      },
    );
    const third = await submit(recovered, "turn-3", "Look up the value, then re-read the notes.");
    assert.equal(object(third.params)["status"], "completed");
    assert.equal(requests.length, 6);
    assert.equal(mcpApprovals, 2, "the tool call was not put to the user");
    assert.equal(serverCalls.length, 1, "a declined MCP call reached the server");
    assert.equal(script.length, 0);

    // Approving again restores exactly that capability.
    mcpDecision.value = "allow-once";
    script.push(
      (body) => modelCalls({ name: toolName(body), callId: "lookup-call-3", args: {} }),
      (body) => {
        assert(outputOf(body, "lookup-call-3").includes("2026-07-28"));
        return message("Lookup completed.");
      },
    );
    const fourth = await submit(recovered, "turn-4", "Look up the value once more.");
    assert.equal(object(fourth.params)["status"], "completed");
    assert.equal(requests.length, 8);
    assert.equal(serverCalls.length, 2);
    assert.equal(mcpApprovals, 3);
    stopApproving2();
  } finally {
    for (const client of clients) await client.close();
    await application?.close();
    await wire.close();
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(sentinelRequests, 0);
}, 90000);
