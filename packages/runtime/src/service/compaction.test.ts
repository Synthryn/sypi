import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { object, result, notification } from "../../../../tests/helpers/service-provider-rpc.ts";
import {
  connectPrivateLocalService,
  type PrivateLocalConnection,
} from "../../../client/src/local-connection.ts";
import { createRemoteProfilePeer } from "../../../client/src/remote-profile-peer.ts";
import { parseContextConsent } from "../../../client/src/context.ts";
import { encodeRpcRequest, parseRpcEnvelope } from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { startPrivateRuntimeApplication, type PrivateRuntimeProvider } from "./application.ts";
import { openJournal } from "../storage/journal.ts";
import { UNKNOWN_MODEL_LIMITS, type ModelContextLimits } from "../context/capacity.ts";

const older = "Older factual conversation. ".repeat(500);
const customPrompt = "Preserve the unique acceptance task and decisions.";
function reply(text: string): Response {
  return new Response(
    `data: ${JSON.stringify({ id: "reply", object: "chat.completion.chunk", created: 1, model: "selected-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}
async function fixture(
  options: {
    settings?: ControlObject;
    limits?: ModelContextLimits;
    cancelSummary?: boolean;
    toolFollowup?: boolean;
  } = {},
) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-context-acceptance-"));
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  writeFileSync(join(root, "workspace", "note.txt"), "Retained original output.");
  const requests: ControlObject[] = [];
  let sentinelCalls = 0;
  let summaryStarted!: () => void;
  const summarizing = new Promise<void>((resolve) => {
    summaryStarted = resolve;
  });
  const provider: PrivateRuntimeProvider = {
    kind: "chat-completions",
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
    fetcher: async (_url, init) => {
      if (typeof init?.body !== "string") throw new Error("Expected serialized model request");
      const body = object(JSON.parse(init.body));
      requests.push(body);
      if (JSON.stringify(body).includes(customPrompt)) {
        summaryStarted();
        if (options.cancelSummary) {
          await new Promise<void>((_resolve, reject) => {
            const abort = () => reject(new Error("summary cancelled"));
            if (init?.signal?.aborted) abort();
            else init?.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        return reply("A concise task handoff.");
      }
      if (options.toolFollowup && requests.length === 2) {
        return new Response(
          `data: ${JSON.stringify({ id: "tool-reply", object: "chat.completion.chunk", created: 1, model: "selected-model", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "read-note", type: "function", function: { name: "read", arguments: JSON.stringify({ path: "note.txt" }) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return reply(requests.length === 1 ? older : "Continued.");
    },
  };
  const application = await startPrivateRuntimeApplication({
    stateDirectory: join(root, "state"),
    workspaceDirectory: join(root, "workspace"),
    grants: [{ id: "read-note", directory: ".", operations: ["read"] }],
    provider,
    additionalProviders: [
      {
        ...provider,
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
  await submit("Establish previous conversation.");
  const peer = createRemoteProfilePeer(control);
  await peer.setContextSettings(profileId, {
    updates: { warningThreshold: 1, summaryPrompt: customPrompt, ...options.settings },
  });
  return {
    root,
    application,
    client,
    control,
    peer,
    profileId,
    requests,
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
    expect(f.requests[1]?.["tools"]).toBeUndefined();
    expect(JSON.stringify(f.requests[2])).toContain("A concise task handoff.");
    expect(JSON.stringify(f.requests[2])).toContain(
      "Continue with this exact newest user message.",
    );
    expect(JSON.stringify(f.requests[2])).not.toContain(older);
    expect(f.sentinelCalls()).toBe(0);
    const scope = consent.offer.plan.scope;
    await f.client.close();
    await f.control.close();
    await f.application.close();
    const journal = await openJournal(join(f.root, "state", "journal.sqlite"));
    try {
      expect((await journal.compaction.latest(scope))?.text).toBe("A concise task handoff.");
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
    expect(await f.peer.getContextState(f.profileId)).toMatchObject({ state: "declined" });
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
    expect(await f.peer.getContextState(f.profileId)).toMatchObject({ state: "committed" });
  } finally {
    await f.close();
  }
});

it("next-run stages the checkpoint while preserving the creating request and activates it in the next run", async () => {
  const f = await fixture({
    settings: { compaction: "auto", method: "truncate", boundary: "next-run" },
  });
  try {
    expect((await f.submit("Creating run.")).params).toMatchObject({ status: "completed" });
    expect(JSON.stringify(f.requests[1])).toContain(older);
    expect(await f.peer.getContextState(f.profileId)).toMatchObject({ state: "committed" });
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
      contextWindow: 2000,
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
    expect(await f.peer.getContextState(f.profileId)).toMatchObject({
      state: "ready",
      capacity: { inputAllowance: null, ratio: null, limits: { contextWindow: null } },
    });
  } finally {
    await f.close();
  }
});

it("Stop during summary reports cancellation without installing a checkpoint or rewriting history", async () => {
  const f = await fixture({ cancelSummary: true, settings: { compaction: "auto" } });
  try {
    const terminal = f.submit("Cancel this preparation.");
    await f.summarizing;
    const snapshot = object(result(await f.rpc(f.control, "client.runtime.open", {})));
    const activeStop = object(snapshot["activeStop"]);
    result(
      await f.rpc(f.control, "client.session.stop", {
        identity: activeStop["identity"],
        submissionId: activeStop["submissionId"],
        execution: activeStop["execution"],
      }),
    );
    expect((await terminal).params).toMatchObject({ status: "stopped" });
    expect(await f.peer.getContextState(f.profileId)).toMatchObject({ state: "cancelled" });
    expect(f.requests).toHaveLength(2);
    await f.peer.setContextSettings(f.profileId, { updates: { warningThreshold: 100 } });
    result(await f.rpc(f.control, "client.queue.continue", {}));
    await f.submit("History remains available.");
    expect(JSON.stringify(f.requests[2])).toContain(older);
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
  } finally {
    await f.close();
  }
});
