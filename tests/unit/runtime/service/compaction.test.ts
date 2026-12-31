import { withoutRequestContext } from "../../../helpers/request-context.ts";
import { configurePromptAdditions } from "../../../../packages/runtime/src/context/prompt-additions.ts";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eventFrame } from "../../../helpers/aws-event-stream.ts";
import { parseContributorReadback } from "../../../../packages/runtime/src/usage/contributors.ts";
import { object, result, notification } from "../../../helpers/service-provider-rpc.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../../packages/client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { parseContextConsent } from "../../../../packages/client/src/context.ts";
import {
  encodeRpcRequest,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { ProviderAccounts } from "../../../../packages/runtime/src/service/provider-accounts.ts";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import type { PrivateRuntimeProvider } from "../../../../packages/runtime/src/service/application/types.ts";
import {
  openJournal,
  type ConversationScope,
} from "../../../../packages/runtime/src/storage/journal.ts";
import {
  UNKNOWN_MODEL_LIMITS,
  type ModelContextLimits,
} from "../../../../packages/runtime/src/context/capacity.ts";
import {
  createOriginalCollector,
  createOriginalStore,
} from "../../../../packages/runtime/src/artifacts/originals.ts";
import { ORIGINAL_DAY_MS } from "../../../../packages/runtime/src/artifacts/retention.ts";

// Numbered so the reply is long without repeating itself, which the loop guard would stop.
const older = Array.from({ length: 500 }, (_, i) => `Older factual conversation ${i}. `).join("");
// The system prompt, tool definitions and per-request context make the first request about 4100
// tokens, so a window that models "the first request fits, the one after `older` does not" must sit between the two.
const SMALL_WINDOW = 5500;
const NATIVE_SUMMARY = "Native summary written by the provider.";
const customPrompt = "Preserve the unique acceptance task and decisions.";
type Family =
  | "responses"
  | "messages"
  | "generate-content"
  | "bedrock-converse"
  | "chat-completions";
const event = (type: string, fields: ControlObject) =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
const sse = (body: string) =>
  new Response(body, { headers: { "content-type": "text/event-stream" } });
function nativeReply(family: Family, text: string): Response {
  if (family === "chat-completions") return reply(text);
  if (family === "generate-content")
    return sse(
      `data: ${JSON.stringify({ candidates: [{ index: 0, content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }] })}\n\n`,
    );
  if (family === "messages")
    return sse(
      event("message_start", {
        message: {
          id: "reply",
          type: "message",
          role: "assistant",
          model: "selected-model",
          content: [],
        },
      }) +
        event("content_block_start", { index: 0, content_block: { type: "text", text } }) +
        event("content_block_stop", { index: 0 }) +
        event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null } }) +
        event("message_stop", {}),
    );
  if (family === "responses") {
    const item = {
      id: "text",
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    return sse(
      event("response.output_item.added", {
        response_id: "reply",
        output_index: 0,
        item: { ...item, content: [] },
      }) +
        event("response.output_text.done", {
          response_id: "reply",
          output_index: 0,
          content_index: 0,
          item_id: "text",
          text,
        }) +
        event("response.output_item.done", { response_id: "reply", output_index: 0, item }) +
        event("response.completed", {
          response_id: "reply",
          response: { id: "reply", status: "completed", output: [item] },
        }),
    );
  }
  return new Response(
    Buffer.concat([
      eventFrame("messageStart", { role: "assistant" }),
      eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text } }),
      eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
      eventFrame("messageStop", { stopReason: "end_turn" }),
    ]),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
}
function reply(text: string): Response {
  return new Response(
    `data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", created: 1, model: "selected-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}
async function fixture(
  options: {
    settings?: ControlObject;
    family?: Family;
    limits?: ModelContextLimits;
    cancelSummary?: boolean;
    failSummary?: boolean;
    /** What the provider answers the summary request with. */
    summary?: string;
    /** How the provider answers an on-demand (native) summary request. */
    native?: "summary" | "refuse";
    refuse?: { count: number; response: () => Response };
    toolFollowup?: boolean;
    seedHistory?: boolean | number;
    /** The first reply is short too, so the oldest exchange is smaller than any summary of it. */
    shortFirst?: boolean;
    note?: string;
  } = {},
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-acceptance-"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  writeFileSync(join(root, "workspace", "note.txt"), options.note ?? "Retained original output.");
  const family = options.family ?? "chat-completions";
  const requests: ControlObject[] = [];
  const betas: (string | null)[] = [];
  let sentinelCalls = 0;
  let refusals = 0;
  let summaryStarted!: () => void;
  const summarizing = new Promise<void>((resolve) => {
    summaryStarted = resolve;
  });
  const base = {
    label: "Selected",
    credentialReference: "selected-credential",
    modelReference: "selected-reference",
    toolDescriptions: { read: "Read an allowed file." },
    selection: { accountId: "selected-account", apiKey: "selected-key", model: "selected-model" },
    contextLimits: options.limits ?? {
      contextWindow: 30000,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "acceptance limit",
    },
    fetcher: async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (typeof init?.body !== "string") throw new Error("Expected serialized model request");
      const body = object(JSON.parse(init.body));
      requests.push(body);
      betas.push(new Headers(init.headers).get("anthropic-beta"));
      if (body["compaction"] !== undefined) {
        if (options.native === "refuse") return new Response("{}", { status: 400 });
        return sse(
          event("message_start", {
            message: {
              id: "n",
              type: "message",
              role: "assistant",
              model: "selected-model",
              content: [],
            },
          }) +
            event("content_block_start", {
              index: 0,
              content_block: { type: "compaction", content: NATIVE_SUMMARY, signature: "sig" },
            }) +
            event("content_block_stop", { index: 0 }) +
            event("message_delta", { delta: { stop_reason: "compaction", stop_sequence: null } }) +
            event("message_stop", {}),
        );
      }
      if (JSON.stringify(body).includes(customPrompt)) {
        if (options.failSummary) return nativeReply(family, "");
        summaryStarted();
        if (options.cancelSummary) {
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(new Error("summary cancelled"));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        return nativeReply(family, options.summary ?? "A concise task handoff.");
      }
      if (options.refuse && requests.length > 1 && refusals++ < options.refuse.count)
        return options.refuse.response();
      if (options.toolFollowup && requests.length === 2) {
        return new Response(
          `data: ${JSON.stringify({ id: "tool-reply", object: "chat.completion.chunk", created: 1, model: "selected-model", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "read-note", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "note.txt" }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return nativeReply(
        family,
        requests.length === 1 && !options.shortFirst ? older : "Continued.",
      );
    },
  };
  const provider: PrivateRuntimeProvider =
    family === "bedrock-converse"
      ? {
          ...base,
          kind: family,
          maxOutputTokens: 32,
          selection: { ...base.selection, region: "us-east-1" },
        }
      : family === "messages" || family === "generate-content"
        ? { ...base, kind: family, maxOutputTokens: 32 }
        : { ...base, kind: family };
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    grants: [{ id: "read-note", directory: ".", operations: ["read"] }],
    provider,
    additionalProviders: [
      {
        ...base,
        kind: "chat-completions",
        label: "Sentinel",
        credentialReference: "sentinel-credential",
        modelReference: "sentinel-reference",
        selection: {
          accountId: "sentinel-account",
          apiKey: "sentinel-key",
          model: "sentinel-model",
        },
        fetcher: async () => {
          sentinelCalls++;
          throw new Error("unselected destination invoked");
        },
      },
    ],
  });
  const clients: PrivateLocalConnection[] = [];
  const connect = async (principal: "user" | "model" = "user") => {
    const client = await connectPrivateLocalService({
      clientInstanceId: "context-user",
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths[principal],
    });
    clients.push(client);
    return client;
  };
  const client = await connect();
  const control = await connect();
  let id = 0;
  const rpc = async (connection: PrivateLocalConnection, method: string, params: ControlObject) =>
    parseRpcEnvelope(
      await connection.sendFrame(encodeRpcRequest(method, `context-${++id}`, params)),
    );
  const opened = object(result(await rpc(client, "client.runtime.open", {})));
  const profileId = object(opened["profile"])["id"];
  if (typeof profileId !== "string") throw new Error("Expected profile identity");
  const sessionId = object(opened["session"])["id"];
  if (typeof sessionId !== "string") throw new Error("Expected session identity");
  let sequence = 0;
  const submit = async (text: string) => {
    const terminal = notification(client, "runtime.session.terminal");
    const current = object(result(await rpc(control, "client.runtime.open", {})));
    const admitted = result(
      await rpc(control, "client.session.submit", {
        sequenceId: `submission-${++sequence}`,
        payload: { text },
        selectionRevision: current["selectionRevision"],
      }),
    );
    expect(admitted).toMatchObject({ status: "admitted" });
    return terminal;
  };
  const established = await submit("Establish previous conversation.");
  const firstTokens = Math.ceil(Buffer.byteLength(JSON.stringify(requests[0])) / 3);
  const window = options.limits?.contextWindow;
  if (typeof window === "number" && window < 30000 && firstTokens >= window * 0.8)
    throw new Error(`the first request (${firstTokens} tokens) must fit the ${window} window`);
  if (options.seedHistory) {
    const journal = await openJournal(join(root, "state", "journal.sqlite"));
    const scope: ConversationScope = {
      identity: object(established.params)["identity"] as unknown as ConversationScope["identity"],
      clientId: "context-user",
      submissionId: "seed-history",
      profileId,
    };
    try {
      await journal.admit({ scope, payload: { text: "Seed prior history." } });
      await journal.conversation.appendRecord({
        ...scope,
        recordId: "seed-user",
        kind: "user-message",
        content: { text: "Seed prior history." },
      });
      for (
        let index = 0;
        index < (typeof options.seedHistory === "number" ? options.seedHistory : 125);
        index++
      )
        await journal.conversation.appendRecord({
          ...scope,
          recordId: `seed-assistant-${index}`,
          kind: "assistant-message",
          content: { text: `Prior factual step ${index}.` },
          provider: { providerId: "seed-provider", accountBindingId: "seed-account" },
        });
      await journal.conversation.completeSubmission(scope);
    } finally {
      await journal.close();
    }
  }
  const peer = createRemoteProfilePeer(control);
  await peer.setContextSettings(profileId, {
    updates: {
      warningThreshold: 1,
      keepRecentTokens: 0,
      summaryPrompt: customPrompt,
      ...options.settings,
    },
  });
  return {
    root,
    provider,
    application,
    client,
    control,
    peer,
    profileId,
    sessionId,
    requests,
    betas,
    summarizing,
    rpc,
    connect,
    submit,
    sentinelCalls: () => sentinelCalls,
    async close() {
      for (const connection of clients) await connection.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("Once uses only the selected binding and custom prompt, installs a durable checkpoint and preserves earlier history", async () => {
  const f = await fixture();
  try {
    const pending = notification(f.control, "runtime.context.consent.pending");
    const terminal = f.submit("Continue with this exact newest user message.");
    const consent = parseContextConsent((await pending).params);
    expect(f.requests).toHaveLength(1);
    expect(consent.offer.disclosure).toContain("do not pin");
    await f.peer.decideContextConsent(consent.target, "once");
    expect((await terminal).params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(3);
    expect(f.requests[1]).toMatchObject({ model: "selected-model" });
    expect(JSON.stringify(f.requests[1])).toContain(customPrompt);
    // The summary request keeps the session's tool list so the provider's cached prefix serves it too.
    expect(f.requests[1]?.["tools"]).toEqual(f.requests[0]?.["tools"]);
    expect(JSON.stringify(f.requests[2])).toContain("A concise task handoff.");
    expect(JSON.stringify(f.requests[2])).toContain(
      "Continue with this exact newest user message.",
    );
    expect(JSON.stringify(f.requests[2])).not.toContain(older);
    expect(JSON.stringify(f.requests[2])).toContain("Establish previous conversation.");
    expect(f.sentinelCalls()).toBe(0);
    const scope = consent.offer.plan.scope;
    await f.client.close();
    await f.control.close();
    await f.application.close();
    const journal = await openJournal(join(f.root, "state", "journal.sqlite"));
    try {
      // The compacted user prompt survives word for word beside the summary.
      expect((await journal.compaction.latest(scope))?.text).toBe(
        'A concise task handoff.\n\n[User prompts from the compacted history, verbatim, oldest first]\n["Establish previous conversation."]',
      );
      const originalCut = await journal.conversation.readRequestCut(
        scope,
        consent.offer.plan.requestId,
      );
      expect(JSON.stringify(originalCut)).toContain(older);
    } finally {
      await journal.close();
    }
  } finally {
    await f.close();
  }
});

it("Decline leaves the model request and canonical projection unchanged", async () => {
  const f = await fixture();
  try {
    const pending = notification(f.control, "runtime.context.consent.pending");
    const terminal = f.submit("Continue unchanged.");
    const consent = parseContextConsent((await pending).params);
    await f.peer.decideContextConsent(consent.target, "decline");
    expect((await terminal).params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain(older);
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "declined" });
  } finally {
    await f.close();
  }
});

it("saved auto truncation compacts without consent and makes zero summary model calls", async () => {
  const f = await fixture({ settings: { compaction: "auto", method: "truncate" } });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain("omitted deterministically");
    expect(JSON.stringify(f.requests[1])).not.toContain(older);
    expect(JSON.stringify(f.requests[1])).toContain("Newest stays verbatim.");
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "committed" });
  } finally {
    await f.close();
  }
});

it("snapcompact skips a model not known to read images and summarizes instead", async () => {
  const f = await fixture({ settings: { compaction: "auto", method: "snapcompact" } });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(JSON.stringify(f.requests[2])).toContain("A concise task handoff.");
    expect(JSON.stringify(f.requests)).not.toContain("attachment-image");
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "committed" });
  } finally {
    await f.close();
  }
});

for (const [asked, method] of [
  ["together", "snapcompact"],
  ["mistral", "summary"],
] as const) {
  it(`a ${asked} turn takes the window and image support from its own listing of a shared model id`, async () => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-shared-"));
    const state = join(root, "state");
    const workspace = join(root, "workspace");
    mkdirSync(state, { mode: 0o700 });
    mkdirSync(workspace);
    let turns = 0;
    const fetcher = async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith("/models")) return reply(turns++ === 0 ? older : "Continued.");
      const model = { id: "shared", context_window: 200_000 };
      return Response.json({
        object: "list",
        data: [{ ...model, supports_image_input: url.includes("together") }],
      });
    };
    const accounts = new ProviderAccounts(state, workspace, fetcher);
    const saved = ["together", "mistral"].map((provider) =>
      accounts.saveCredential(
        { provider, accountId: `${provider}-main`, model: "shared", optionsJson: "" },
        `sk-live-${provider}-0123456789`,
      ),
    );
    const application = await startPrivateRuntimeApplication({
      stateDirectory: state,
      workspaceDirectory: workspace,
      accountFetcher: fetcher,
      provider: {
        kind: "chat-completions",
        label: "Unused",
        credentialReference: "unused-credential",
        modelReference: "unused-reference",
        selection: { accountId: "unused", apiKey: "unused-key", model: "unused-model" },
        fetcher,
      },
    });
    const client = await connectPrivateLocalService({
      socketPath: application.socketPath,
      credentialPath: application.credentialPaths.user,
    });
    try {
      const peer = createRemoteProfilePeer(client);
      let id = 0;
      const rpc = async (rpcMethod: string, params: ControlObject) =>
        result(
          parseRpcEnvelope(
            await client.sendFrame(encodeRpcRequest(rpcMethod, `shared-${++id}`, params)),
          ),
        );
      const profileId = (await peer.openWorkspace()).runtime.profile.id;
      const bindings = await peer.listProviderBindings();
      const chosen = bindings.find(
        (binding) => binding.credentialReference === saved[asked === "together" ? 0 : 1]?.id,
      );
      if (!chosen) throw new Error("Missing saved binding");
      await peer.selectProviderBinding(
        profileId,
        chosen.credentialReference,
        chosen.modelReference,
      );
      await peer.loadDraft(profileId);
      await peer.setContextSettings(profileId, {
        updates: {
          compaction: "auto",
          method: "snapcompact",
          warningThreshold: 100,
          keepRecentTokens: 0,
          summaryPrompt: customPrompt,
        },
      });
      const submit = async (text: string) => {
        const terminal = notification(client, "runtime.session.terminal");
        await rpc("client.session.submit", {
          sequenceId: `shared-submission-${++id}`,
          payload: { text },
          selectionRevision: peer.getSelectionRevision?.(profileId),
        });
        return (await terminal).params;
      };
      expect(await submit("Establish previous conversation.")).toMatchObject({
        status: "completed",
      });
      const sessionId = (await peer.openWorkspace()).runtime.session.id;
      await peer.requestCompaction(sessionId, {});
      const terminal = object(await submit("Newest stays verbatim."));
      expect(terminal).toMatchObject({ status: "completed" });
      expect((await peer.getContextState(sessionId))?.offer?.plan.method).toBe(method);
      // No picker was opened: the turn itself learned the window from the account's list.
      expect((await peer.getContextState(sessionId))?.capacity?.limits.contextWindow).toBe(200_000);
    } finally {
      await client.close();
      await application.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

// The tool list is most of a request: with it the summary request is about 10k tokens, without it about 5.5k.
for (const [fits, contextWindow] of [
  [true, 200_000],
  [false, 8000],
] as const) {
  it(`a summary request ${fits ? "that fits keeps" : "that only fits without them drops"} the tool list`, async () => {
    const f = await fixture({
      limits: { contextWindow, maxInputTokens: null, maxOutputTokens: null, source: "test limit" },
      settings: { warningThreshold: 100 },
    });
    try {
      await f.peer.requestCompaction(f.sessionId, {});
      expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
        status: "completed",
      });
      const summary = f.requests.find((body) => JSON.stringify(body).includes(customPrompt));
      expect(summary).toBeDefined();
      expect(summary?.["tools"] !== undefined).toBe(fits);
    } finally {
      await f.close();
    }
  });
}

for (const decision of ["once", "decline", "auto"] as const) {
  it(`conversation record limit ${decision} preserves history and permits approved continuation`, async () => {
    const f = await fixture({
      limits: UNKNOWN_MODEL_LIMITS,
      seedHistory: true,
      settings: { warningThreshold: 100, method: "truncate" },
    });
    try {
      expect(f.requests).toHaveLength(1);
      if (decision === "auto")
        await f.peer.setContextSettings(f.profileId, { updates: { compaction: "auto" } });
      const pending =
        decision === "auto" ? null : notification(f.control, "runtime.context.consent.pending");
      const terminal = f.submit("Keep this newest request.");
      let offer;
      let callsBeforeDecision: number | null = null;
      if (pending) {
        const consent = parseContextConsent((await pending).params);
        offer = consent.offer;
        callsBeforeDecision = f.requests.length;
        await f.peer.decideContextConsent(
          consent.target,
          decision === "decline" ? "decline" : "once",
        );
      }
      expect((await terminal).params).toMatchObject({
        status: decision === "decline" ? "failed" : "completed",
      });
      const state = await f.peer.getContextState(f.sessionId);
      offer ??= state?.offer;
      if (!offer) throw new Error("Missing cut-limit compaction offer");
      const plan = offer.plan;
      expect(callsBeforeDecision).toBe(decision === "auto" ? null : 1);
      expect(offer.capacity).toMatchObject({
        trigger: "conversation-record-limit",
        conversation: { records: 129 },
      });
      expect(offer.disclosure).toContain("conversation record limit");
      expect(offer.disclosure).toContain("Keep newest user message verbatim");
      expect(state?.state).toBe(decision === "decline" ? "declined" : "committed");
      expect(state?.reason?.includes("Run /compact")).toBe(decision === "decline");
      expect(f.requests).toHaveLength(decision === "decline" ? 1 : 2);
      expect(JSON.stringify(f.requests.at(-1))).not.toContain(older);
      expect(JSON.stringify(f.requests.at(-1)).includes("Keep this newest request.")).toBe(
        decision !== "decline",
      );
      const following =
        decision === "decline" ? null : await f.submit("Continue after checkpoint.");
      expect(following?.params ?? { status: "not-submitted" }).toMatchObject({
        status: decision === "decline" ? "not-submitted" : "completed",
      });
      await f.client.close();
      await f.control.close();
      await f.application.close();
      const journal = await openJournal(join(f.root, "state", "journal.sqlite"));
      try {
        const checkpoint = await journal.compaction.latest(plan.scope);
        expect(checkpoint?.plan.id).toBe(decision === "decline" ? undefined : plan.id);
        // Canonical records remain available even after a checkpoint replaces their projection.
        expect(
          await journal.conversation.readLatestAssistantText({
            ...plan.scope,
            submissionId: "submission-1",
          }),
        ).toBe(older);
        expect(await journal.readSubmission(plan.scope)).toBeDefined();
        expect(plan.sourceSequences).toHaveLength(128);
      } finally {
        await journal.close();
      }
    } finally {
      await f.close();
    }
  });
}

for (const mode of ["ask", "auto"] as const) {
  it(`record-limit ${mode} compaction retains the active tool continuation`, async () => {
    const f = await fixture({
      limits: UNKNOWN_MODEL_LIMITS,
      seedHistory: 123,
      toolFollowup: true,
      settings: { warningThreshold: 100, method: "truncate", compaction: mode },
    });
    try {
      const approvalPending = notification(f.control, "runtime.approval.pending");
      const pending =
        mode === "ask" ? notification(f.control, "runtime.context.consent.pending") : null;
      const terminal = f.submit("Read note.txt and continue.");
      await approvalPending;
      const approval = (await f.peer.openWorkspace()).pendingApproval;
      if (!approval) throw new Error("read approval missing");
      await f.peer.decideApproval(approval, "allow-once");
      let consentEvidence: unknown = null;
      if (pending) {
        const consent = parseContextConsent((await pending).params);
        consentEvidence = {
          records: consent.offer.capacity.conversation?.records,
          retained: consent.offer.plan.retainedSequences.length,
          dispatched: f.requests.length,
        };
        await f.peer.decideContextConsent(consent.target, "once");
      }
      expect(consentEvidence).toEqual(
        mode === "ask" ? { records: 129, retained: 3, dispatched: 2 } : null,
      );
      expect((await terminal).params).toMatchObject({ status: "completed" });
      expect(f.requests).toHaveLength(3);
      const messages = withoutRequestContext(f.requests[2]?.["messages"]) as ControlObject[];
      expect(messages.slice(-3)).toMatchObject([
        { role: "user", content: "Read note.txt and continue." },
        { role: "assistant", tool_calls: [{ id: "read-note" }] },
        {
          role: "tool",
          tool_call_id: "read-note",
          content: expect.stringContaining("Retained original output."),
        },
      ]);
      expect(JSON.stringify(messages)).not.toContain(older);
    } finally {
      await f.close();
    }
  });
}

it("next-run stages the checkpoint while preserving the creating request and activates it in the next run", async () => {
  const f = await fixture({
    settings: { compaction: "auto", method: "truncate", boundary: "next-run" },
  });
  try {
    expect((await f.submit("Creating run.")).params).toMatchObject({ status: "completed" });
    expect(JSON.stringify(f.requests[1])).toContain(older);
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "committed" });
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 100 } });
    expect((await f.submit("Following run.")).params).toMatchObject({ status: "completed" });
    expect(JSON.stringify(f.requests[2])).not.toContain(older);
    expect(JSON.stringify(f.requests[2])).toContain("omitted deterministically");
    expect(JSON.stringify(f.requests[2])).toContain("Creating run.");
  } finally {
    await f.close();
  }
});

it("estimated overflow pauses and Send unchanged sends the original request", async () => {
  const f = await fixture({
    limits: {
      contextWindow: SMALL_WINDOW,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "small selected limit",
    },
    settings: { compaction: "auto" },
  });
  try {
    const pending = notification(f.control, "runtime.context.consent.pending");
    const terminal = f.submit("Send unchanged.");
    const consent = parseContextConsent((await pending).params);
    expect(consent.offer.capacity.trigger).toBe("estimated-overflow");
    expect(f.requests).toHaveLength(1);
    await f.peer.decideContextConsent(consent.target, "send-unchanged");
    expect((await terminal).params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain(older);
    expect(JSON.stringify(f.requests[1])).toContain("Send unchanged.");
  } finally {
    await f.close();
  }
});

it("unknown limits proceed and report unknown allowance", async () => {
  const f = await fixture({ limits: UNKNOWN_MODEL_LIMITS });
  try {
    expect((await f.submit("Continue with unknown limits.")).params).toMatchObject({
      status: "completed",
    });
    expect(f.requests).toHaveLength(2);
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({
      state: "ready",
      capacity: { inputAllowance: null, ratio: null, limits: { contextWindow: null } },
    });
  } finally {
    await f.close();
  }
});

for (const scenario of ["decline", "summary-failure", "next-run"] as const) {
  it(`continues after overflow ${scenario} without leaving an open submission`, async () => {
    const f = await fixture({
      failSummary: scenario === "summary-failure",
      limits: {
        contextWindow: scenario === "summary-failure" ? 30000 : SMALL_WINDOW,
        maxInputTokens: null,
        maxOutputTokens: null,
        source: "continuation boundary",
      },
      settings: {
        compaction: scenario === "summary-failure" ? "ask" : "auto",
        ...(scenario === "next-run" ? { method: "truncate", boundary: "next-run" } : {}),
      },
    });
    try {
      const pending = notification(f.control, "runtime.context.consent.pending");
      const terminal = f.submit("Overflow preparation.");
      const consent = parseContextConsent((await pending).params);
      expect(consent.offer.capacity.trigger).toBe(
        scenario === "summary-failure" ? "warning" : "estimated-overflow",
      );
      await f.peer.decideContextConsent(
        consent.target,
        scenario === "decline" ? "decline" : "once",
      );
      // A warning-level summary was not needed, so its failure leaves the message to run.
      expect((await terminal).params).toMatchObject({
        status: scenario === "summary-failure" ? "completed" : "failed",
      });
      await f.peer.setContextSettings(f.profileId, {
        updates: { warningThreshold: 100, compaction: "ask", method: "truncate" },
      });
      const following = f.submit("Continue after preparation.");
      if (scenario === "decline") {
        const nextConsent = parseContextConsent(
          (await notification(f.control, "runtime.context.consent.pending")).params,
        );
        await f.peer.decideContextConsent(nextConsent.target, "send-unchanged");
      }
      expect((await following).params).toMatchObject({ status: "completed" });
      expect(JSON.stringify(f.requests.at(-1))).toContain("Continue after preparation.");
      expect(JSON.stringify(f.requests.at(-1)).includes(older)).toBe(scenario !== "next-run");
    } finally {
      await f.close();
    }
  });
}

it("Stop during summary reports cancellation without installing a checkpoint or rewriting history", async () => {
  const f = await fixture({ cancelSummary: true, settings: { compaction: "auto" } });
  try {
    const terminal = f.submit("Cancel this preparation.");
    await f.summarizing;
    const preparing = await f.peer.getContextState(f.sessionId);
    const plan = preparing?.offer?.plan;
    if (!plan) throw new Error("Preparing checkpoint plan missing");
    const snapshot = object(result(await f.rpc(f.control, "client.runtime.open", {})));
    const activeStop = object(snapshot["activeStop"]);
    result(
      await f.rpc(f.control, "client.session.stopAndContinue", {
        identity: activeStop["identity"],
        submissionId: activeStop["submissionId"],
        execution: activeStop["execution"],
      }),
    );
    expect((await terminal).params).toMatchObject({ status: "stopped" });
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "cancelled" });
    expect(f.requests).toHaveLength(2);
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 100 } });
    expect((await f.submit("Continue after Stop.")).params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(3);
    await f.client.close();
    await f.control.close();
    await f.application.close();
    const journal = await openJournal(join(f.root, "state", "journal.sqlite"));
    try {
      expect(await journal.compaction.latest(plan.scope)).toBeUndefined();
      expect(
        JSON.stringify(await journal.conversation.readRequestCut(plan.scope, plan.requestId)),
      ).toContain(older);
      expect((await journal.compaction.attempts(plan.scope, plan.requestId)).at(-1)?.status).toBe(
        "cancelled",
      );
      const interrupted = (await journal.readSubmission(plan.scope))?.effects.find(
        (effect) => effect.effectId === `context-summary:${plan.id}`,
      );
      expect(interrupted).toBeDefined();
      expect(interrupted?.outcome).toBeNull();
    } finally {
      await journal.close();
    }
  } finally {
    await f.close();
  }
});

it("consent refuses non-user principals and stale targets while allowing the exact user decision", async () => {
  const f = await fixture();
  try {
    const model = await f.connect("model");
    const pending = notification(f.control, "runtime.context.consent.pending");
    const terminal = f.submit("Consent security control.");
    const consent = parseContextConsent((await pending).params);
    expect(
      await f.rpc(model, "client.context.consent.decide", {
        target: { ...consent.target },
        choice: "once",
      }),
    ).toMatchObject({ error: { code: -32001 } });
    expect(
      await f.rpc(f.control, "client.context.consent.decide", {
        target: { ...consent.target, runId: "stale-run" },
        choice: "once",
      }),
    ).toMatchObject({ error: { code: -32006 } });
    expect(f.requests).toHaveLength(1);
    await f.peer.decideContextConsent(consent.target, "once");
    expect((await terminal).params).toMatchObject({ status: "completed" });
    expect(
      await f.rpc(f.control, "client.context.consent.decide", {
        target: { ...consent.target },
        choice: "once",
      }),
    ).toMatchObject({ error: { code: -32006 } });
    expect(f.requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});

it("next-run preparation happens once even when the creating run makes another tool request", async () => {
  const f = await fixture({
    toolFollowup: true,
    settings: { compaction: "auto", method: "truncate", boundary: "next-run" },
  });
  try {
    const approvalPending = notification(f.control, "runtime.approval.pending");
    const terminal = f.submit("Read note.txt and continue.");
    await approvalPending;
    const approval = (await f.peer.openWorkspace()).pendingApproval;
    if (!approval) throw new Error("read approval missing");
    await f.peer.decideApproval(approval, "allow-once");
    expect((await terminal).params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(3);
    expect(JSON.stringify(f.requests[2])).toContain(older);
    expect(JSON.stringify(f.requests[2])).toContain("Retained original output.");
    await f.peer.setContextSettings(f.profileId, {
      updates: { compaction: "ask", method: "summary", boundary: "next-request" },
    });
    const pending = notification(f.control, "runtime.context.consent.pending");
    const following = f.submit("Summarize the previous original reference.");
    const consent = parseContextConsent((await pending).params);
    expect(consent.offer.originals).toHaveLength(1);
    const original = consent.offer.originals[0];
    if (!original || original.expiresAt === null) throw new Error("Original expiry missing");
    const expiresAt = original.expiresAt;
    expect(original).toMatchObject({ pinned: false, expired: false });
    expect(original.expiresAt).toEqual(expect.any(Number));
    expect(consent.offer.plan.originalReferences).toContain(original.effectId);
    expect(consent.offer.disclosure).toContain("do not pin bytes");
    await f.peer.decideContextConsent(consent.target, "once");
    expect((await following).params).toMatchObject({ status: "completed" });
    await f.client.close();
    await f.control.close();
    await f.application.close();
    const journal = await openJournal(join(f.root, "state", "journal.sqlite"));
    try {
      expect(
        (await journal.compaction.latest(consent.offer.plan.scope))?.plan.originalReferences,
      ).toContain(original.effectId);
      const submission = await journal.readSubmission(original.scope);
      const effect = submission?.effects.find((entry) => entry.effectId === original.effectId);
      if (!effect) throw new Error("Referenced original receipt missing");
      const directory = join(f.root, "state", "originals");
      const collector = createOriginalCollector({
        directory,
        journal,
        retentionDays: () => 7,
        now: () => expiresAt + ORIGINAL_DAY_MS,
        protectedNow: () => false,
      });
      expect(await collector.collect()).toBeGreaterThan(0);
      expect(
        await createOriginalStore({ directory, journal, scope: original.scope }).lifetime(effect),
      ).toMatchObject({ pinned: false, expired: true });
    } finally {
      await journal.close();
    }
  } finally {
    await f.close();
  }
});

it("admitted queued work keeps its Context snapshot after ordinary settings edits", async () => {
  const f = await fixture();
  try {
    const firstPending = notification(f.control, "runtime.context.consent.pending");
    const first = f.submit("Hold for the first consent.");
    const firstConsent = parseContextConsent((await firstPending).params);
    const opened = object(result(await f.rpc(f.control, "client.runtime.open", {})));
    expect(
      result(
        await f.rpc(f.control, "client.session.submit", {
          sequenceId: "queued-snapshot",
          payload: { text: "Queued with ask and summary." },
          selectionRevision: opened["selectionRevision"],
        }),
      ),
    ).toMatchObject({ status: "admitted" });
    await f.peer.setContextSettings(f.profileId, {
      updates: { compaction: "auto", method: "truncate" },
    });
    const queuedPending = notification(f.control, "runtime.context.consent.pending");
    await f.peer.decideContextConsent(firstConsent.target, "decline");
    expect((await first).params).toMatchObject({ status: "completed" });
    const queuedConsent = parseContextConsent((await queuedPending).params);
    expect(queuedConsent.offer.plan).toMatchObject({
      method: "summary",
      scope: { submissionId: "queued-snapshot" },
    });
    expect(f.requests).toHaveLength(2);
    const terminal = notification(f.client, "runtime.session.terminal");
    await f.peer.decideContextConsent(queuedConsent.target, "once");
    expect((await terminal).params).toMatchObject({
      status: "completed",
      submissionId: "queued-snapshot",
    });
    expect(JSON.stringify(f.requests[2])).toContain(customPrompt);
    expect(f.sentinelCalls()).toBe(0);
  } finally {
    await f.close();
  }
});

it("known overflow refuses Send unchanged and prevents a provider request", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-known-overflow-"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"));
  let calls = 0;
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    provider: {
      kind: "messages",
      label: "Known output boundary",
      credentialReference: "known-credential",
      modelReference: "known-model",
      selection: { accountId: "known-account", apiKey: "known-key", model: "known" },
      maxOutputTokens: 100,
      contextLimits: {
        contextWindow: 10000,
        maxInputTokens: null,
        maxOutputTokens: 50,
        source: "known output maximum",
      },
      fetcher: async () => {
        calls++;
        throw new Error("Known overflow must not dispatch");
      },
    },
  });
  const client = await connectPrivateLocalService({
    clientInstanceId: "known-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  const control = await connectPrivateLocalService({
    clientInstanceId: "known-user",
    socketPath: application.socketPath,
    credentialPath: application.credentialPaths.user,
  });
  try {
    const opened = object(
      result(
        parseRpcEnvelope(
          await client.sendFrame(encodeRpcRequest("client.runtime.open", "known-open", {})),
        ),
      ),
    );
    const pending = notification(control, "runtime.context.consent.pending");
    const terminal = notification(client, "runtime.session.terminal");
    result(
      parseRpcEnvelope(
        await client.sendFrame(
          encodeRpcRequest("client.session.submit", "known-submit", {
            sequenceId: "known-overflow",
            payload: { text: "Cannot fit required output." },
            selectionRevision: opened["selectionRevision"],
          }),
        ),
      ),
    );
    const consent = parseContextConsent((await pending).params);
    expect(consent.offer.capacity.trigger).toBe("known-overflow");
    const peer = createRemoteProfilePeer(control);
    await expect(peer.decideContextConsent(consent.target, "send-unchanged")).rejects.toThrow(
      "invalid, stale or not offered",
    );
    expect(calls).toBe(0);
    await peer.decideContextConsent(consent.target, "decline");
    expect((await terminal).params).toMatchObject({ status: "failed" });
    expect(calls).toBe(0);
  } finally {
    await client.close();
    await control.close();
    await application.close();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const family of [
  "responses",
  "messages",
  "generate-content",
  "bedrock-converse",
  "chat-completions",
] as const) {
  it(`${family} dispatches native checkpoint blocks with finalized contributor receipts`, async () => {
    const f = await fixture({ family, settings: { compaction: "auto", method: "truncate" } });
    try {
      const terminal = await f.submit("Newest projection.");
      expect(terminal.params).toMatchObject({ status: "completed" });
      expect(f.requests).toHaveLength(2);
      const dispatched = f.requests[1];
      if (!dispatched) throw new Error("Missing dispatched request");
      const key =
        family === "responses" ? "input" : family === "generate-content" ? "contents" : "messages";
      const history = dispatched[key];
      if (!Array.isArray(history)) throw new Error("Missing native history");
      // A chat-completions request leads with the address instructions as a system message.
      const checkpoint = object(history[family === "chat-completions" ? 1 : 0]);
      const text = JSON.stringify(checkpoint);
      expect(text).toContain("omitted deterministically");
      const checkpointText = expect.stringContaining("omitted deterministically");
      const expectedCheckpoint = {
        messages: { role: "assistant", content: [{ type: "text", text: checkpointText }] },
        "bedrock-converse": { role: "assistant", content: [{ text: checkpointText }] },
        "generate-content": { role: "model", parts: [{ text: checkpointText }] },
        responses: { role: "assistant", content: checkpointText },
        "chat-completions": { role: "assistant", content: checkpointText },
      }[family];
      expect(checkpoint).toEqual(expectedCheckpoint);
      expect(JSON.stringify(dispatched)).not.toContain(older);
      expect(JSON.stringify(dispatched)).toContain("Newest projection.");
      const receipt = parseContributorReadback(
        result(
          await f.rpc(f.control, "client.session.contributors.get", {
            sessionId: f.sessionId,
            submissionId: object(terminal.params)["submissionId"],
          }),
        ),
      );
      if (!receipt) throw new Error("Missing contributor readback");
      expect(receipt.requests).toHaveLength(1);
      const contributors = receipt.requests[0]?.contributors ?? [];
      expect(contributors.filter((entry) => entry.redacted.kind === "user-message")).toHaveLength(
        1,
      );
      expect(
        contributors.filter((entry) => entry.redacted.kind === "assistant-message"),
      ).toHaveLength(0);
      const plan = (await f.peer.getContextState(f.sessionId))?.offer?.plan;
      if (!plan) throw new Error("Missing compaction provenance");
      expect(plan.sourceSequences.length).toBeGreaterThan(0);
      for (const sequence of plan.sourceSequences)
        expect(
          contributors.some(
            (entry) => entry.sourceId === `conversation-v1:${f.profileId}:${sequence}`,
          ),
        ).toBe(false);
    } finally {
      await f.close();
    }
  });
}

it("a manual compaction runs before the next request with the person's instructions and no consent prompt", async () => {
  const f = await fixture({ settings: { warningThreshold: 100 } });
  try {
    expect(
      await f.peer.requestCompaction(f.sessionId, { instructions: "Keep the API names." }),
    ).toBe(true);
    const terminal = await f.submit("Continue after the manual compaction.");
    expect(terminal.params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(3);
    expect(JSON.stringify(f.requests[1])).toContain(customPrompt);
    expect(JSON.stringify(f.requests[1])).toContain("Keep the API names.");
    expect(JSON.stringify(f.requests[2])).toContain("A concise task handoff.");
    expect(JSON.stringify(f.requests[2])).not.toContain(older);
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({
      state: "committed",
      summary: "A concise task handoff.",
    });
    // It was one ask: the next message compacts nothing.
    await f.submit("A later message.");
    expect(f.requests).toHaveLength(4);
  } finally {
    await f.close();
  }
});

it("compaction state belongs to one session: a second session of the profile neither inherits nor overwrites it", async () => {
  const f = await fixture({ settings: { warningThreshold: 100 } });
  try {
    const first = f.sessionId;
    await f.peer.requestCompaction(first, { instructions: "Keep the API names." });
    const created = object(
      result(await f.rpc(f.control, "client.session.create", { profileId: f.profileId })),
    );
    const second = object(created["session"])["id"] as string;
    expect(second).not.toBe(first);
    // The window that watches terminals follows the submitting window into each session.
    await f.rpc(f.client, "client.session.open", { sessionId: second });

    // The ask staged in the first session is not spent by the second one.
    const before = f.requests.length;
    await f.submit("A message in the second session.");
    expect(f.requests).toHaveLength(before + 1);
    expect(JSON.stringify(f.requests[before])).not.toContain(customPrompt);
    expect((await f.peer.getContextState(second))?.state).toBe("ready");
    expect((await f.peer.getContextState(first))?.state).toBe("ready");

    // Control: the first session still holds it, and compacting there leaves the second's readback alone.
    await f.rpc(f.control, "client.session.open", { sessionId: first });
    await f.rpc(f.client, "client.session.open", { sessionId: first });
    await f.submit("Back in the first session.");
    expect(JSON.stringify(f.requests[before + 1])).toContain("Keep the API names.");
    expect(await f.peer.getContextState(first)).toMatchObject({ state: "committed" });
    expect((await f.peer.getContextState(second))?.state).toBe("ready");
  } finally {
    await f.close();
  }
});

it("a committed compaction leaves a marker in the transcript that a reopened runtime still shows", async () => {
  const f = await fixture({ settings: { warningThreshold: 100 } });
  try {
    await f.peer.requestCompaction(f.sessionId, {});
    await f.submit("Continue after the manual compaction.");
    const markerOf = async () =>
      (await f.peer.openWorkspace()).runtime.transcript.filter((entry) => entry.kind === "system");
    const [marker] = await markerOf();
    expect(marker).toMatchObject({
      kind: "system",
      status: "completed",
      content: "A concise task handoff.",
    });
    expect(marker?.replaced).toBeGreaterThan(0);
    // It reads just before the message of the request that compacted, not at the end.
    const transcript = (await f.peer.openWorkspace()).runtime.transcript;
    const at = transcript.findIndex((entry) => entry.kind === "system");
    expect(transcript[at + 1]).toMatchObject({
      kind: "user",
      content: "Continue after the manual compaction.",
    });
    // A later message must not add a second marker, and the readback repeating must not either.
    await f.submit("A later message.");
    expect(await markerOf()).toHaveLength(1);
    // Closing the runtime and opening the saved state again still has it: the marker is durable.
    await f.client.close();
    await f.control.close();
    await f.application.close();
    const reopened = await startPrivateRuntimeApplication({
      stateDirectory: join(f.root, "state"),
      workspaceDirectory: join(f.root, "workspace"),
      provider: f.provider,
    });
    const connection = await connectPrivateLocalService({
      socketPath: reopened.socketPath,
      credentialPath: reopened.credentialPaths.user,
    });
    try {
      const again = (await createRemoteProfilePeer(connection).openWorkspace()).runtime.transcript;
      expect(again.filter((entry) => entry.kind === "system")).toMatchObject([
        { content: "A concise task handoff." },
      ]);
    } finally {
      await connection.close();
      await reopened.close();
    }
  } finally {
    await f.close();
  }
});

it("a withdrawn manual compaction leaves the next request alone", async () => {
  const f = await fixture({ settings: { warningThreshold: 100 } });
  try {
    await f.peer.requestCompaction(f.sessionId, {});
    expect(await f.peer.requestCompaction(f.sessionId, { cancel: true })).toBe(true);
    expect(await f.peer.requestCompaction(f.sessionId, { cancel: true })).toBe(false);
    await f.submit("Plain message.");
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain(older);
  } finally {
    await f.close();
  }
});

it("a side question reaches the selected model alone and never enters the conversation", async () => {
  const f = await fixture({ settings: { warningThreshold: 100 } });
  try {
    const answer = await f.peer.askSide(f.sessionId, "ask-1", "What does ECONNRESET mean?");
    expect(answer).toEqual({ status: "answered", text: "Continued." });
    const side = JSON.stringify(f.requests[1]);
    expect(side).toContain("ECONNRESET");
    expect(side).not.toContain(older);
    expect(f.requests[1]?.["tools"]).toBeUndefined();
    await f.submit("The next real message.");
    expect(JSON.stringify(f.requests[2])).not.toContain("ECONNRESET");
    expect(JSON.stringify(f.requests[2])).toContain(older);
    expect(f.sentinelCalls()).toBe(0);
  } finally {
    await f.close();
  }
});

// A request this size is below every token threshold but above a body the Messages API accepts.
const BYTE_LIMIT = 20_000;
const bytesOf = (body: ControlObject | undefined) => Buffer.byteLength(JSON.stringify(body));

it("a Messages request over maxRequestBytes is compacted, and the same request under it is sent whole", async () => {
  const f = await fixture({
    family: "messages",
    settings: {
      warningThreshold: 100,
      compaction: "auto",
      method: "truncate",
      maxRequestBytes: BYTE_LIMIT,
    },
  });
  try {
    expect(bytesOf(f.requests[0])).toBeLessThan(BYTE_LIMIT);
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain("omitted deterministically");
    expect(bytesOf(f.requests[1])).toBeLessThan(BYTE_LIMIT);
  } finally {
    await f.close();
  }
  const whole = await fixture({
    family: "messages",
    settings: { warningThreshold: 100, compaction: "auto", method: "truncate" },
  });
  try {
    await whole.peer.setContextSettings(whole.profileId, {
      updates: { maxRequestBytes: bytesOf(whole.requests[0]) + 40_000 },
    });
    await whole.submit("Newest stays verbatim.");
    expect(whole.requests).toHaveLength(2);
    expect(JSON.stringify(whole.requests[1])).toContain(older);
  } finally {
    await whole.close();
  }
});

it("a declined compaction of an oversize request sends nothing and says to run /compact", async () => {
  const f = await fixture({
    family: "messages",
    settings: { warningThreshold: 100, maxRequestBytes: BYTE_LIMIT },
  });
  try {
    const pending = notification(f.control, "runtime.context.consent.pending");
    const terminal = f.submit("Too big to send.");
    const consent = parseContextConsent((await pending).params);
    expect(consent.offer.capacity.trigger).toBe("request-byte-limit");
    await f.peer.decideContextConsent(consent.target, "decline");
    await terminal;
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({
      state: "declined",
      reason: expect.stringContaining("/compact"),
    });
    expect(f.requests).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("methodFallback truncate omits older history when the summary fails, and none stops", async () => {
  const fallback = await fixture({
    failSummary: true,
    settings: { compaction: "auto", method: "summary", methodFallback: "truncate" },
  });
  try {
    expect((await fallback.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(JSON.stringify(fallback.requests.at(-1))).toContain("omitted deterministically");
    expect(JSON.stringify(fallback.requests.at(-1))).not.toContain(older);
  } finally {
    await fallback.close();
  }
  const stopped = await fixture({
    failSummary: true,
    settings: { compaction: "auto", method: "summary" },
    limits: {
      contextWindow: SMALL_WINDOW,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "continuation boundary",
    },
  });
  try {
    // Overflow asks first, also with compaction on auto.
    const pending = notification(stopped.control, "runtime.context.consent.pending");
    const terminal = stopped.submit("Newest stays verbatim.");
    const consent = parseContextConsent((await pending).params);
    await stopped.peer.decideContextConsent(consent.target, "once");
    expect((await terminal).params).toMatchObject({ status: "failed" });
    expect(await stopped.peer.getContextState(stopped.sessionId)).toMatchObject({
      state: "failed",
    });
  } finally {
    await stopped.close();
  }
});

it("keepRecentTokens keeps whole earlier messages instead of compacting them away", async () => {
  const f = await fixture({
    settings: { compaction: "auto", method: "truncate", keepRecentTokens: 100_000 },
  });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).toContain(older);
  } finally {
    await f.close();
  }
});

it("reserveTokens shrinks the usable window so a request that otherwise fits is compacted", async () => {
  const limits = {
    contextWindow: 30000,
    maxInputTokens: null,
    maxOutputTokens: null,
    source: "reserve fixture",
  };
  const reserved = await fixture({
    limits,
    settings: {
      warningThreshold: 100,
      compaction: "auto",
      method: "truncate",
      reserveTokens: 24_000,
    },
  });
  try {
    const pending = notification(reserved.control, "runtime.context.consent.pending");
    const terminal = reserved.submit("Newest stays verbatim.");
    const consent = parseContextConsent((await pending).params);
    expect(consent.offer.capacity.trigger).toBe("estimated-overflow");
    await reserved.peer.decideContextConsent(consent.target, "once");
    await terminal;
    expect(JSON.stringify(reserved.requests.at(-1))).toContain("omitted deterministically");
  } finally {
    await reserved.close();
  }
  const free = await fixture({
    limits,
    settings: { warningThreshold: 100, compaction: "auto", method: "truncate" },
  });
  try {
    await free.submit("Newest stays verbatim.");
    expect(JSON.stringify(free.requests.at(-1))).toContain(older);
  } finally {
    await free.close();
  }
});

it("includeModel and workspaceTree add the model's name and the workspace's file names to the instructions", async () => {
  const f = await fixture({
    settings: { warningThreshold: 100, includeModel: "on", workspaceTree: "shallow" },
  });
  try {
    await f.submit("Where am I?");
    const sent = JSON.stringify(f.requests[1]);
    expect(sent).toContain("This request goes to the model selected-model.");
    expect(sent).toContain("note.txt");
    expect(JSON.stringify(f.requests[0])).not.toContain("note.txt");
  } finally {
    await f.close();
  }
});

it("the personality sentence and appended text follow the base instructions in the request", async () => {
  configurePromptAdditions({ personality: "concise", append: "Answer in French." });
  const f = await fixture({ settings: { warningThreshold: 100, includeModel: "on" } });
  try {
    await f.submit("Hello");
    const sent = JSON.stringify(f.requests[1]);
    const base = sent.indexOf("This request goes to the model selected-model.");
    const style = sent.indexOf("Keep replies short and to the point.");
    const appended = sent.indexOf("Answer in French.");
    expect(base).toBeGreaterThanOrEqual(0);
    expect(style).toBeGreaterThan(base);
    expect(appended).toBeGreaterThan(style);
  } finally {
    configurePromptAdditions({});
    await f.close();
  }
  const plain = await fixture({ settings: { warningThreshold: 100, includeModel: "on" } });
  try {
    await plain.submit("Hello");
    expect(JSON.stringify(plain.requests[1])).not.toContain("Answer in French.");
  } finally {
    await plain.close();
  }
});

// Warning threshold 100 keeps the preflight from compacting, so only the provider refusal can.
const noPreflight = { compaction: "auto", warningThreshold: 100 };
const tooLarge = () => new Response("", { status: 413 });
const overflowCases = {
  messages: tooLarge,
  "chat-completions": () =>
    Response.json(
      { error: { code: "context_length_exceeded", message: "too many tokens" } },
      { status: 400 },
    ),
  responses: () =>
    Response.json(
      {
        error: {
          code: "context_length_exceeded",
          message: "Your input exceeds the context window.",
        },
      },
      { status: 400 },
    ),
  "generate-content": () =>
    Response.json(
      {
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          message:
            "The input token count (40000) exceeds the maximum number of tokens allowed (30000).",
        },
      },
      { status: 400 },
    ),
  "bedrock-converse": () =>
    Response.json(
      { message: "Input is too long for requested model." },
      { status: 400, headers: { "x-amzn-errortype": "ValidationException" } },
    ),
} as const;

for (const family of [
  "messages",
  "chat-completions",
  "responses",
  "generate-content",
  "bedrock-converse",
] as const) {
  it(`${family}: a provider overflow refusal compacts as a known overflow and retries once`, async () => {
    const f = await fixture({
      family,
      settings: noPreflight,
      refuse: { count: 1, response: overflowCases[family] },
    });
    try {
      expect((await f.submit("Newest after provider refusal.")).params).toMatchObject({
        status: "completed",
      });
      // established, refused, summary, retry
      expect(f.requests).toHaveLength(4);
      expect(JSON.stringify(f.requests[1])).toContain(older);
      expect(JSON.stringify(f.requests[2])).toContain(customPrompt);
      expect(JSON.stringify(f.requests[3])).toContain("A concise task handoff.");
      expect(JSON.stringify(f.requests[3])).not.toContain(older);
    } finally {
      await f.close();
    }
  });
}

it("a second overflow refusal on the retry ends the turn without a third request", async () => {
  const f = await fixture({
    settings: noPreflight,
    refuse: { count: 2, response: tooLarge },
  });
  try {
    expect((await f.submit("Refused twice.")).params).toMatchObject({ status: "failed" });
    expect(f.requests).toHaveLength(4);
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({
      state: "blocked",
      reason: expect.stringContaining("did not reduce the request enough"),
      capacity: { trigger: "known-overflow" },
    });
  } finally {
    await f.close();
  }
});

it("an overflow refusal whose summary also fails ends the turn after one summary attempt", async () => {
  const f = await fixture({
    failSummary: true,
    settings: noPreflight,
    refuse: { count: 1, response: tooLarge },
  });
  try {
    expect((await f.submit("Summary cannot help.")).params).toMatchObject({ status: "failed" });
    expect(f.requests).toHaveLength(3);
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({
      state: "failed",
      reason: expect.stringContaining("Summary failed"),
      capacity: { trigger: "known-overflow" },
    });
  } finally {
    await f.close();
  }
});

it("an unrelated 400 refusal does not compact", async () => {
  const f = await fixture({
    settings: noPreflight,
    refuse: {
      count: 1,
      response: () =>
        Response.json(
          { error: { type: "invalid_request_error", message: "tools.0.input_schema is invalid" } },
          { status: 400 },
        ),
    },
  });
  try {
    expect((await f.submit("Bad tool schema.")).params).toMatchObject({ status: "failed" });
    expect(f.requests).toHaveLength(2);
  } finally {
    await f.close();
  }
});

async function turnWithToolResult(f: Awaited<ReturnType<typeof fixture>>) {
  const approvalPending = notification(f.control, "runtime.approval.pending");
  const terminal = f.submit("Read note.txt and continue.");
  await approvalPending;
  const approval = (await f.peer.openWorkspace()).pendingApproval;
  if (!approval) throw new Error("read approval missing");
  await f.peer.decideApproval(approval, "allow-once");
  expect((await terminal).params).toMatchObject({ status: "completed" });
}

it("/compact shake over the wire leaves out older tool results with no model call and keeps the newest turn", async () => {
  const f = await fixture({
    toolFollowup: true,
    note: `Retained original output. ${"Bulky tool output line. ".repeat(400)}`,
    settings: { warningThreshold: 100 },
  });
  try {
    await turnWithToolResult(f);
    expect(f.requests).toHaveLength(3);
    expect(await f.peer.requestCompaction(f.sessionId, { method: "shake" })).toBe(true);
    await f.peer.setContextSettings(f.profileId, { updates: { shakeTargetTokens: 0 } });
    expect((await f.submit("Newest question stays whole.")).params).toMatchObject({
      status: "completed",
    });
    // Exactly one more request: the turn itself. No summary request was made.
    expect(f.requests).toHaveLength(4);
    const sent = JSON.stringify(f.requests[3]);
    expect(sent).not.toContain(customPrompt);
    expect(sent).not.toContain("Retained original output.");
    expect(sent).toContain("Newest question stays whole.");
    expect(sent).toContain(older);
  } finally {
    await f.close();
  }
});

it("a compaction request with an unknown method is refused with -32602 and stages nothing", async () => {
  const f = await fixture({ settings: { warningThreshold: 100 } });
  try {
    const refused = await f.rpc(f.control, "client.context.compact.request", {
      sessionId: f.sessionId,
      method: "zip",
    });
    expect(refused).toMatchObject({ kind: "response", error: { code: -32602 } });
    expect(JSON.stringify(refused)).toContain("shake");
    await f.submit("Nothing was staged.");
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1])).not.toContain(customPrompt);
  } finally {
    await f.close();
  }
});

it("methodOrder tries shake first and falls through to the summary when shake saves nothing", async () => {
  const f = await fixture({
    settings: { compaction: "auto", methodOrder: "shake, summary", warningThreshold: 1 },
  });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    // No tool result existed to leave out, so the summary ran.
    expect(JSON.stringify(f.requests[1])).toContain(customPrompt);
    expect(JSON.stringify(f.requests.at(-1))).toContain("A concise task handoff.");
  } finally {
    await f.close();
  }
});

it("methodOrder summary then truncate falls back when the summary fails, like methodFallback", async () => {
  const f = await fixture({
    failSummary: true,
    settings: { compaction: "auto", methodOrder: "summary, truncate" },
  });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(JSON.stringify(f.requests.at(-1))).toContain("omitted deterministically");
    expect(JSON.stringify(f.requests.at(-1))).not.toContain(older);
  } finally {
    await f.close();
  }
});

it("async compaction prepares the summary before the threshold and installs it without a second summary request", async () => {
  const f = await fixture({
    settings: { compaction: "auto", async: "on", warningThreshold: 100 },
  });
  try {
    // The second request sits between 80% of the threshold and the threshold: it prepares, never blocks.
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 33 } });
    expect((await f.submit("A short follow-up.")).params).toMatchObject({ status: "completed" });
    await f.summarizing;
    // The turn's own request and the prepared summary ran side by side.
    expect(f.requests).toHaveLength(3);
    expect(f.requests.filter((r) => JSON.stringify(r).includes(customPrompt))).toHaveLength(1);
    // The next message crosses the threshold and takes the ready summary: no further summary request.
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 1 } });
    expect((await f.submit("Now past the threshold.")).params).toMatchObject({
      status: "completed",
    });
    expect(f.requests.filter((r) => JSON.stringify(r).includes(customPrompt))).toHaveLength(1);
    expect(JSON.stringify(f.requests.at(-1))).toContain("A concise task handoff.");
    expect(JSON.stringify(f.requests.at(-1))).not.toContain(older);
  } finally {
    await f.close();
  }
});

it("async: a summary prepared for history that a compaction since replaced is discarded, not installed", async () => {
  const f = await fixture({
    settings: { compaction: "auto", async: "on", warningThreshold: 100 },
  });
  try {
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 33 } });
    await f.submit("A short follow-up.");
    await f.summarizing;
    const summaries = () => f.requests.filter((r) => JSON.stringify(r).includes(customPrompt));
    expect(summaries()).toHaveLength(1);
    // A manual compaction installs a new checkpoint, so the prepared summary no longer has its parent.
    expect(await f.peer.requestCompaction(f.sessionId, { instructions: "Replace it." })).toBe(true);
    await f.submit("After the manual compaction.");
    expect(summaries()).toHaveLength(2);
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 1 } });
    await f.submit("Past the threshold again.");
    // The stale prepared summary was discarded: the threshold summarized afresh.
    expect(summaries()).toHaveLength(3);
  } finally {
    await f.close();
  }
});

it("cold resume compacts only once the prompt cache window has passed, and only above its token floor", async () => {
  const f = await fixture({
    settings: {
      compaction: "auto",
      warningThreshold: 100,
      coldResumeMinutes: 5,
      coldResumeTokens: 1,
    },
  });
  const summaries = () => f.requests.filter((r) => JSON.stringify(r).includes(customPrompt));
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    await f.submit("Soon after the last request.");
    expect(summaries()).toHaveLength(0);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await f.peer.setContextSettings(f.profileId, { updates: { coldResumeTokens: 10_000_000 } });
    await f.submit("Cold, but below the token floor.");
    expect(summaries()).toHaveLength(0);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await f.peer.setContextSettings(f.profileId, { updates: { coldResumeTokens: 1 } });
    await f.submit("Cold and above the floor.");
    expect(summaries()).toHaveLength(1);
    expect(JSON.stringify(f.requests.at(-1))).toContain("A concise task handoff.");
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "committed" });
  } finally {
    vi.useRealTimers();
    await f.close();
  }
});

it("async off sends no summary request even with the context near the threshold", async () => {
  const f = await fixture({
    settings: { compaction: "auto", async: "off", warningThreshold: 33 },
  });
  try {
    expect((await f.submit("A short follow-up.")).params).toMatchObject({ status: "completed" });
    expect(f.requests).toHaveLength(2);
    expect(f.requests.filter((r) => JSON.stringify(r).includes(customPrompt))).toHaveLength(0);
  } finally {
    await f.close();
  }
});

it("a shake that does not shrink the request is undone: the results stay in this and the next request", async () => {
  // The note is shorter than the stand-in that would replace it, so shaking cannot save anything.
  const f = await fixture({ toolFollowup: true, settings: { warningThreshold: 100 } });
  try {
    await turnWithToolResult(f);
    expect(await f.peer.requestCompaction(f.sessionId, { method: "shake" })).toBe(true);
    await f.peer.setContextSettings(f.profileId, { updates: { shakeTargetTokens: 0 } });
    await f.submit("First question after the shake.");
    expect(JSON.stringify(f.requests.at(-1))).toContain("Retained original output.");
    await f.submit("Second question after the shake.");
    expect(JSON.stringify(f.requests.at(-1))).toContain("Retained original output.");
  } finally {
    await f.close();
  }
});

it("a chat reopened after a restart is cold only once the journal's last request is older than the window", async () => {
  const f = await fixture({
    settings: {
      compaction: "auto",
      warningThreshold: 100,
      coldResumeMinutes: 5,
      coldResumeTokens: 1,
    },
  });
  const summaries = () => f.requests.filter((r) => JSON.stringify(r).includes(customPrompt));
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    await f.client.close();
    await f.control.close();
    await f.application.close();
    let sequence = 0;
    const submitAfterRestart = async (text: string) => {
      const app = await startPrivateRuntimeApplication({
        stateDirectory: join(f.root, "state"),
        workspaceDirectory: join(f.root, "workspace"),
        provider: f.provider,
      });
      const connection = await connectPrivateLocalService({
        clientInstanceId: "context-user",
        socketPath: app.socketPath,
        credentialPath: app.credentialPaths.user,
      });
      try {
        const terminal = notification(connection, "runtime.session.terminal");
        // Profile settings do not outlive the runtime in this fixture, so each start sets them again.
        await createRemoteProfilePeer(connection).setContextSettings(f.profileId, {
          updates: {
            warningThreshold: 100,
            keepRecentTokens: 0,
            summaryPrompt: customPrompt,
            compaction: "auto",
            coldResumeMinutes: 5,
            coldResumeTokens: 1,
          },
        });
        const current = object(
          result(
            parseRpcEnvelope(
              await connection.sendFrame(
                encodeRpcRequest("client.runtime.open", "reopen-open", {}),
              ),
            ),
          ),
        );
        const admitted = result(
          parseRpcEnvelope(
            await connection.sendFrame(
              encodeRpcRequest("client.session.submit", `reopen-${++sequence}`, {
                sequenceId: `restarted-${sequence}`,
                payload: { text },
                selectionRevision: current["selectionRevision"],
              }),
            ),
          ),
        );
        expect(admitted).toMatchObject({ status: "admitted" });
        expect((await terminal).params).toMatchObject({ status: "completed" });
      } finally {
        await connection.close();
        await app.close();
      }
    };
    // Reopened within the window: the journal knows the last request was recent, so not cold.
    vi.setSystemTime(Date.now() + 60_000);
    await submitAfterRestart("Back after a minute.");
    expect(summaries()).toHaveLength(0);
    // Reopened after the window: cold, so it compacts before the threshold.
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await submitAfterRestart("Back after six minutes.");
    expect(summaries()).toHaveLength(1);
    expect(JSON.stringify(f.requests.at(-1))).toContain("A concise task handoff.");
  } finally {
    vi.useRealTimers();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("nativeCompaction on lets Anthropic write the summary, with the beta, and installs it as the checkpoint", async () => {
  const f = await fixture({
    family: "messages",
    native: "summary",
    settings: { compaction: "auto", method: "summary", nativeCompaction: "on" },
  });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    const native = f.requests.findIndex((body) => body["compaction"] !== undefined);
    expect(native).toBeGreaterThan(0);
    expect(f.betas[native]).toContain("compact-2026-09-04");
    // No ordinary summary request follows a successful native one.
    expect(f.requests.filter((body) => JSON.stringify(body).includes(customPrompt))).toHaveLength(
      1,
    );
    expect(JSON.stringify(f.requests.at(-1))).toContain(NATIVE_SUMMARY);
    expect(f.betas.at(-1)).toBeNull();
  } finally {
    await f.close();
  }
});

it("a refused native compaction falls back to the ordinary summary", async () => {
  const f = await fixture({
    family: "messages",
    native: "refuse",
    settings: { compaction: "auto", method: "summary", nativeCompaction: "on" },
  });
  try {
    expect((await f.submit("Newest stays verbatim.")).params).toMatchObject({
      status: "completed",
    });
    expect(f.requests.filter((body) => body["compaction"] !== undefined)).toHaveLength(1);
    expect(JSON.stringify(f.requests.at(-1))).toContain("A concise task handoff.");
    expect(JSON.stringify(f.requests.at(-1))).not.toContain(NATIVE_SUMMARY);
  } finally {
    await f.close();
  }
});

it("nativeCompaction is off by default: the summary request carries no compaction field or beta", async () => {
  const f = await fixture({
    family: "messages",
    native: "summary",
    settings: { compaction: "auto", method: "summary" },
  });
  try {
    await f.submit("Newest stays verbatim.");
    expect(f.requests.some((body) => body["compaction"] !== undefined)).toBe(false);
    expect(f.betas.length).toBeGreaterThan(1);
    expect(f.betas.filter((beta) => beta !== null)).toEqual([]);
    expect(JSON.stringify(f.requests.at(-1))).toContain("A concise task handoff.");
  } finally {
    await f.close();
  }
});

for (const compaction of ["ask", "auto"] as const) {
  it(`the default settings (${compaction}) carry a session of short messages past the record limit`, async () => {
    const f = await fixture({
      limits: UNKNOWN_MODEL_LIMITS,
      seedHistory: true,
      shortFirst: true,
      // What a new profile has: keep 20,000 tokens, summarize, warn at 90 %.
      settings: { compaction, keepRecentTokens: 20_000, warningThreshold: 90 },
    });
    try {
      const asked =
        compaction === "ask"
          ? notification(f.control, "runtime.context.consent.pending").then(async (notice) => {
              const consent = parseContextConsent(notice.params);
              await f.peer.decideContextConsent(consent.target, "once");
              return consent.offer.capacity.trigger;
            })
          : undefined;
      const terminal = await f.submit("Newest message, kept word for word.");
      expect(terminal.params).toMatchObject({ status: "completed" });
      expect(await asked).toBe(compaction === "ask" ? "conversation-record-limit" : undefined);
      const sent = JSON.stringify(f.requests.at(-1));
      expect(sent).toContain("Newest message, kept word for word.");
      expect(sent.split("A concise task handoff.")).toHaveLength(2);
      // The next message is an ordinary one: no second question.
      const before = f.requests.length;
      expect((await f.submit("And one more.")).params).toMatchObject({ status: "completed" });
      expect(f.requests).toHaveLength(before + 1);
    } finally {
      await f.close();
    }
  });
}

// The session is short of its record limit after Compact and reaches it again within these turns.
describe("a session after Compact", () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeAll(async () => {
    f = await fixture({
      limits: UNKNOWN_MODEL_LIMITS,
      seedHistory: 100,
      shortFirst: true,
      settings: { compaction: "auto", keepRecentTokens: 20_000, warningThreshold: 90 },
    });
  });
  afterAll(() => f.close());

  it("compacts when asked", async () => {
    expect(
      await f.rpc(f.control, "client.context.compact.request", { sessionId: f.sessionId }),
    ).not.toHaveProperty("error");
  });

  it.each([
    [1, 24],
    [25, 48],
    [49, 70],
  ])("goes on for short turns %i to %i", async (first, last) => {
    for (let turn = first; turn <= last; turn++)
      expect((await f.submit(`Short turn ${turn}.`)).params).toMatchObject({ status: "completed" });
    expect(JSON.stringify(f.requests.at(-1))).toContain(`Short turn ${last}.`);
  });
});

it("a 16,000-token window compacts with the default kept span", async () => {
  const f = await fixture({
    limits: {
      contextWindow: 16_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "acceptance limit",
    },
    settings: { compaction: "auto", keepRecentTokens: 20_000, warningThreshold: 90 },
  });
  try {
    for (const turn of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      expect((await f.submit(`Turn ${turn}. ${"detail ".repeat(500)}end.`)).params).toMatchObject({
        status: "completed",
      });
    expect(JSON.stringify(f.requests)).toContain(customPrompt);
  } finally {
    await f.close();
  }
});

it("Compact says that everything is protected instead of summarizing too little", async () => {
  const f = await fixture({
    limits: UNKNOWN_MODEL_LIMITS,
    settings: { compaction: "auto", keepRecentTokens: 20_000, warningThreshold: 90 },
  });
  try {
    await f.submit("A second short message.");
    const changed = notification(f.control, "runtime.context.changed", (notice) =>
      JSON.stringify(notice.params).includes("protected 20,000 tokens"),
    );
    await f.rpc(f.control, "client.context.compact.request", { sessionId: f.sessionId });
    const before = f.requests.length;
    expect((await f.submit("A third one.")).params).toMatchObject({ status: "completed" });
    expect((await changed).params).toMatchObject({
      reason: expect.stringContaining("All of it is within the protected 20,000 tokens"),
    });
    expect(f.requests).toHaveLength(before + 1);
  } finally {
    await f.close();
  }
});

it("a compaction that cannot get under the record limit says to hand off or fork", async () => {
  const f = await fixture({
    // The summary is larger than the whole window, so installing it cannot help.
    limits: {
      contextWindow: 16_000,
      maxInputTokens: null,
      maxOutputTokens: null,
      source: "acceptance limit",
    },
    seedHistory: true,
    summary: "long ".repeat(12_000),
    settings: { compaction: "auto", keepRecentTokens: 20_000, warningThreshold: 90 },
  });
  try {
    expect(JSON.stringify((await f.submit("Over the limit.")).params)).toContain(
      "Hand off or fork; compacting again will not help.",
    );
  } finally {
    await f.close();
  }
});

it("a failed summary of an unneeded compaction leaves the message to run unchanged", async () => {
  const f = await fixture({
    failSummary: true,
    settings: { warningThreshold: 100, method: "summary" },
  });
  try {
    await f.peer.requestCompaction(f.sessionId, {});
    expect((await f.submit("Still answered.")).params).toMatchObject({ status: "completed" });
    expect(await f.peer.getContextState(f.sessionId)).toMatchObject({ state: "failed" });
  } finally {
    await f.close();
  }
});
