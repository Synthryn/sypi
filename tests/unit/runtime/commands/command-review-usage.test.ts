import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  openUsageReceiptStore,
  readSubmissionUsage,
} from "../../../../packages/runtime/src/storage/usage-receipts.ts";
import { createReviewerAccounting } from "../../../../packages/runtime/src/usage/reviewer.ts";
import { parseUsageReadback } from "../../../../packages/runtime/src/usage/reported.ts";
import { ProfileDraftCatalog } from "../../../../packages/runtime/src/profiles/drafts.ts";
import type { ProfileEntry } from "../../../../packages/runtime/src/profiles/resolve.ts";
import { RuntimeFileExecutionOwner } from "../../../../packages/runtime/src/sessions/file-execution.ts";
import { RuntimeCommandExecutionOwner } from "../../../../packages/runtime/src/sessions/command-execution.ts";
import { appendAdmittedUserMessage } from "../../../../packages/runtime/src/context/request-conversation.ts";
import { createCommandApprovalBoundary } from "../../../../packages/runtime/src/commands/command-approval.ts";
import {
  commandReviewBindings,
  reviewCommand,
  type ChatJudgeRequest,
  type ChatReviewerSelection,
} from "../../../../packages/runtime/src/commands/command-review.ts";
import { COMMAND_REVIEW_OUTPUT_SCHEMA } from "../../../../packages/runtime/src/commands/command-review-schema.ts";
import { createSupportedChatJudgeBackend } from "../../../../packages/runtime/src/commands/command-review-judge.ts";

const execution = {
  profileId: "review-profile",
  runId: "review-run",
  generation: "1",
  configRevision: "config-before-edit",
};
const scope = {
  identity: {
    runtimeId: "review-runtime",
    historyId: "review-history",
    sessionId: execution.profileId,
  },
  clientId: "review-client",
  submissionId: "review-submission",
};
const selection = (
  providerReference: ChatReviewerSelection["providerReference"],
): ChatReviewerSelection => ({
  backend: "chat-judge",
  providerReference,
  modelReference: "exact-selected-review-model",
  credentialReference: "synthetic-review-credential",
});
const bindings = commandReviewBindings({ action: "read", context: "notes", policy: "review" });
function request(signal = new AbortController().signal): ChatJudgeRequest {
  return {
    bindings,
    state: "Read the user-selected notes.",
    signal,
    systemPolicy: "Return a bounded decision.",
    responseFormat: "strict-json-object",
    outputSchema: COMMAND_REVIEW_OUTPUT_SCHEMA,
  };
}
function event(value: Record<string, unknown>): string {
  const type = value["type"];
  if (type !== undefined && typeof type !== "string")
    throw new Error("invalid synthetic event type");
  return `event: ${type ?? "message"}\ndata: ${JSON.stringify(value)}\n\n`;
}
function wire(provider: ChatReviewerSelection["providerReference"], text: string): Response {
  let stream: string;
  if (provider === "anthropic-messages") {
    stream = [
      {
        type: "message_start",
        message: {
          id: "review-message",
          type: "message",
          role: "assistant",
          model: "exact-selected-review-model",
          content: [],
          usage: { input_tokens: 17, output_tokens: 0 },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 3 },
      },
      { type: "message_stop" },
    ]
      .map(event)
      .join("");
  } else if (provider === "openai-responses") {
    const item = {
      id: "review-output",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    };
    stream = [
      { type: "response.output_item.added", response_id: "review-response", output_index: 0, item },
      {
        type: "response.output_text.done",
        response_id: "review-response",
        output_index: 0,
        content_index: 0,
        item_id: item.id,
        text,
      },
      { type: "response.output_item.done", response_id: "review-response", output_index: 0, item },
      {
        type: "response.completed",
        response_id: "review-response",
        response: {
          id: "review-response",
          status: "completed",
          output: [item],
          usage: { input_tokens: 17, output_tokens: 3, total_tokens: 20 },
        },
      },
    ]
      .map(event)
      .join("");
  } else {
    stream = event({
      candidates: [
        { index: 0, content: { role: "model", parts: [{ text }] }, finishReason: "STOP" },
      ],
      usageMetadata: { promptTokenCount: 17, candidatesTokenCount: 3, totalTokenCount: 20 },
    });
  }
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}
async function fixture() {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-review-usage-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const journal = await openJournal(join(stateDirectory, "journal.sqlite"));
  await journal.admit({ scope, payload: { text: "review a requested read" } });
  const store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
  const accounting = createReviewerAccounting({
    journal,
    scope,
    execution,
    callId: "command-call",
    store,
  });
  return { journal, store, accounting, directory, stateDirectory, workspaceDirectory };
}

it("actual three native reviewer adapters retain reported counts for allow deny and malformed decisions", async () => {
  const f = await fixture();
  try {
    let dispatches = 0;
    // test-lint-allow vacuous-universal: iterates a fixed literal list of three providers.
    for (const [index, provider] of (
      ["anthropic-messages", "openai-responses", "google-generate-content"] as const
    ).entries()) {
      let reply = "";
      const backend = createSupportedChatJudgeBackend({
        resolveCredential: async () => ({
          accountId: "synthetic-review-account",
          apiKey: "synthetic-review-secret",
        }),
        fetcher: async (_url, init) => {
          dispatches++;
          const endpoint =
            typeof _url === "string" ? _url : _url instanceof URL ? _url.href : _url.url;
          if (typeof init?.body !== "string") throw new Error("missing native reviewer JSON body");
          expect(`${endpoint} ${init.body}`).toContain("exact-selected-review-model");
          return wire(provider, reply);
        },
      });
      const result = await reviewCommand(
        {
          action: {
            executable: "/workspace/read",
            argv: ["notes"],
            cwd: "/workspace",
            environment: {},
          },
          callId: "command-call",
          execution,
          authorization: {
            status: "allowed",
            userApprovalRequired: false,
            authorizedScope: ["read notes"],
            evidence: [],
          },
          context: {
            userRequest: "Read notes",
            taskObjective: "Read notes",
            priorHistory: [],
            localEvidence: [],
            agentRationale: "Read notes",
          },
          contextAvailable: true,
          selection: selection(provider),
          criteria: { maximumRisk: "low" },
          bindings,
          signal: new AbortController().signal,
        },
        {
          chat: (selected, input) => {
            reply =
              index === 2
                ? "not-json"
                : JSON.stringify({
                    bindings: input.bindings,
                    risk: "low",
                    authorization: "within-scope",
                    decision: index === 1 ? "deny" : "allow",
                    rationale: "A bounded read.",
                  });
            return backend(selected, { ...input, accounting: f.accounting });
          },
        },
      );
      expect(result).toMatchObject(
        index === 2
          ? { status: "unavailable", reason: "malformed" }
          : { status: "reviewed", decision: index === 1 ? "deny" : "allow" },
      );
    }
    expect(dispatches).toBe(3);
    const read = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(read.status).toBe("available");
    expect(parseUsageReadback(read)).toEqual(read);
    expect(
      parseUsageReadback({
        ...read,
        calls: read.calls.map((call) => ({ ...call, reviewer: null })),
      }),
    ).toBeUndefined();
    expect(read.calls).toHaveLength(3);
    expect(read.calls.map((call) => call.call)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: "messages", inputTokens: 17, outputTokens: 3 }),
        expect.objectContaining({ provider: "responses", inputTokens: 17, outputTokens: 3 }),
        expect.objectContaining({
          provider: "generate-content",
          promptTokens: 17,
          candidateTokens: 3,
        }),
      ]),
    );
    await f.journal.close();
    const reopened = await openJournal(join(f.stateDirectory, "journal.sqlite"));
    try {
      const restored = readSubmissionUsage({
        scope,
        profileId: execution.profileId,
        submission: await reopened.readSubmission(scope),
        store: openUsageReceiptStore(f),
        classify: () => undefined,
      });
      expect(restored.calls.map((call) => call.reviewer?.modelReference)).toEqual(
        Array(3).fill("exact-selected-review-model"),
      );
    } finally {
      await reopened.close();
    }
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});

it("same reviewer attempt replay counts once distinct retry twice and conflicting observation is unavailable", async () => {
  const f = await fixture();
  try {
    const selected = selection("openai-responses");
    const attempt = await f.accounting.begin(selected);
    await attempt.completed({ status: "unknown" });
    let read = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(read.calls[0]).toMatchObject({ outcome: null, usageStatus: "unknown" });
    expect(read.calls).toHaveLength(1);
    const originalEffectId = read.calls[0]?.effectId;
    if (!originalEffectId) throw new Error("missing original reviewer effect identity");
    await attempt.completed({ status: "completed", usage: { input_tokens: 17 } });
    await attempt.completed({ status: "completed", usage: { input_tokens: 17 } });
    const retry = await f.accounting.begin(selected);
    await retry.completed({ status: "completed", usage: { input_tokens: 17 } });
    read = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(read.calls).toHaveLength(2);
    expect(read.calls[0]).toMatchObject({ outcome: "completed", usageStatus: "available" });
    expect(read.calls[1]).toMatchObject({ outcome: "completed", usageStatus: "available" });
    await attempt.completed({ status: "completed", usage: { input_tokens: 99 } });
    read = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: openUsageReceiptStore(f),
      classify: () => undefined,
    });
    expect(read.status).toBe("unavailable");
    expect(read.calls.find((call) => call.effectId === originalEffectId)?.usageStatus).toBe(
      "unavailable",
    );
    expect(read.calls.find((call) => call.effectId !== originalEffectId)).toMatchObject({
      outcome: "completed",
      usageStatus: "available",
      call: { inputTokens: 17 },
    });
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});

it("actual reviewer transport failure and cancellation leave unknown provider outcomes", async () => {
  const f = await fixture();
  try {
    const backend = createSupportedChatJudgeBackend({
      resolveCredential: async () => ({
        accountId: "synthetic-review-account",
        apiKey: "synthetic-review-secret",
      }),
      fetcher: async () => {
        throw new Error("synthetic offline transport failure");
      },
    });
    await expect(
      backend(selection("openai-responses"), { ...request(), accounting: f.accounting }),
    ).rejects.toMatchObject({ reason: "transport" });
    const controller = new AbortController();
    controller.abort();
    await expect(
      backend(selection("openai-responses"), {
        ...request(controller.signal),
        accounting: f.accounting,
      }),
    ).rejects.toMatchObject({ reason: "aborted" });
    let fetched: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      fetched = resolve;
    });
    const cancellingBackend = createSupportedChatJudgeBackend({
      resolveCredential: async () => ({
        accountId: "synthetic-review-account",
        apiKey: "synthetic-review-secret",
      }),
      fetcher: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("synthetic cancelled transport")),
            { once: true },
          );
          fetched?.();
        }),
    });
    const active = new AbortController();
    const cancelled = cancellingBackend(selection("openai-responses"), {
      ...request(active.signal),
      accounting: f.accounting,
    });
    await started;
    active.abort();
    await expect(cancelled).rejects.toMatchObject({ reason: "transport" });
    const read = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(read.calls).toHaveLength(2);
    expect(read.calls[0]).toMatchObject({
      outcome: null,
      resultSequence: null,
      usageStatus: "unknown",
    });
    expect(read.calls[1]).toMatchObject({
      outcome: null,
      resultSequence: null,
      usageStatus: "unknown",
    });
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});

it("approval caller abort does not resurrect effects or human fallback when native reviewer transport completes late", async () => {
  const f = await fixture();
  try {
    let deliver: ((value: Response) => void) | undefined;
    let fetched: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      fetched = resolve;
    });
    const backend = createSupportedChatJudgeBackend({
      resolveCredential: async () => ({
        accountId: "synthetic-review-account",
        apiKey: "synthetic-review-secret",
      }),
      fetcher: () => {
        fetched?.();
        return new Promise<Response>((resolve) => {
          deliver = resolve;
        });
      },
    });
    let providerFinished: Promise<unknown> | undefined;
    let fallbacks = 0;
    let effects = 0;
    const boundary = createCommandApprovalBoundary({
      resolveSettings: () => ({
        mode: "auto-approve",
        revision: execution.configRevision,
        reviewer: selection("openai-responses"),
        criteria: { maximumRisk: "low" },
      }),
      currentAuthorization: () => ({
        status: "allowed",
        userApprovalRequired: false,
        authorizedScope: ["read notes"],
        evidence: [],
      }),
      readReviewContext: () => ({
        userRequest: "Read notes",
        taskObjective: "Read notes",
        priorHistory: [],
        localEvidence: [],
        agentRationale: "Read notes",
      }),
      requestUserApproval: () => {
        fallbacks++;
        return { status: "denied" };
      },
      reviewBackends: {
        chat: (selected, input) => {
          providerFinished = backend(selected, { ...input, accounting: f.accounting });
          return providerFinished;
        },
      },
      executeAuthorized: async () => {
        effects++;
        return "unexpected effect";
      },
    });
    const caller = new AbortController();
    const pending = boundary.execute({
      callId: "command-call",
      execution,
      signal: caller.signal,
      action: {
        executable: "/workspace/read",
        argv: ["notes"],
        cwd: "/workspace",
        environment: {},
      },
    });
    await started;
    caller.abort();
    expect(await pending).toEqual({ status: "cancelled" });
    expect([fallbacks, effects]).toEqual([0, 0]);
    const before = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(before.calls[0]?.usageStatus).toBe("unknown");
    if (!deliver) throw new Error("missing synthetic fetch resolver");
    deliver(wire("openai-responses", "malformed decision"));
    if (!providerFinished) throw new Error("missing native reviewer lifecycle");
    await providerFinished.catch(() => undefined);
    const after = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(after.calls).toHaveLength(1);
    const call = after.calls[0];
    // This synthetic transport ignores abort and delivers a complete usage-bearing response.
    expect(call).toMatchObject({
      outcome: "completed",
      usageStatus: "available",
      call: { inputTokens: 17 },
    });
    expect([fallbacks, effects]).toEqual([0, 0]);
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});

it("AlwaysAsk does not dispatch reviewer accounting and permits only exact human approval", async () => {
  let reviews = 0;
  let executions = 0;
  const boundary = createCommandApprovalBoundary({
    resolveSettings: () => ({
      mode: "always-ask",
      revision: execution.configRevision,
      reviewer: selection("openai-responses"),
    }),
    currentAuthorization: () => ({
      status: "allowed",
      userApprovalRequired: false,
      authorizedScope: ["read notes"],
      evidence: [],
    }),
    readReviewContext: () => ({
      userRequest: "Read notes",
      taskObjective: "Read notes",
      priorHistory: [],
      localEvidence: [],
      agentRationale: "Read notes",
    }),
    requestUserApproval: (input) => ({ status: "approved", binding: input.bindings.decision }),
    reviewBackends: {
      chat: async () => {
        reviews++;
        throw new Error("unexpected review");
      },
    },
    executeAuthorized: async () => {
      executions++;
      return "read permitted";
    },
  });
  const result = await boundary.execute({
    callId: "human-command",
    execution,
    action: { executable: "/workspace/read", argv: ["notes"], cwd: "/workspace", environment: {} },
  });
  expect(result.status).toBe("executed");
  expect(reviews).toBe(0);
  expect(executions).toBe(1);
});

it("reviewer model matching credential material is refused before observation or dispatch", async () => {
  const f = await fixture();
  try {
    let dispatched = 0;
    const backend = createSupportedChatJudgeBackend({
      resolveCredential: async () => ({
        accountId: "synthetic-review-account",
        apiKey: "synthetic-review-secret",
      }),
      fetcher: async () => {
        dispatched++;
        return wire("openai-responses", "unused");
      },
    });
    for (const modelReference of [
      "synthetic-review-secret",
      "public-model-synthetic-review-secret",
    ]) {
      await expect(
        backend(
          { ...selection("openai-responses"), modelReference },
          { ...request(), accounting: f.accounting },
        ),
      ).rejects.toMatchObject({ reason: "incomplete-context" });
    }
    expect(dispatched).toBe(0);
    expect((await f.journal.readSubmission(scope))?.effects).toHaveLength(0);
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});

it("public reviewer reference model overlap and attribution storage failure do not change supported provider results", async () => {
  const f = await fixture();
  try {
    let dispatched = 0;
    const backend = createSupportedChatJudgeBackend({
      resolveCredential: async () => ({ accountId: "reviewer", apiKey: "synthetic-review-secret" }),
      fetcher: async () => {
        dispatched++;
        return wire(
          "openai-responses",
          JSON.stringify({
            bindings,
            risk: "low",
            authorization: "within-scope",
            decision: "allow",
            rationale: "A bounded read.",
          }),
        );
      },
    });
    const accounting = createReviewerAccounting({
      journal: f.journal,
      scope,
      execution,
      callId: "storage-failure-command",
      store: {
        ...f.store,
        recordReviewer: () => {
          throw new Error("synthetic metadata storage unavailable");
        },
      },
    });
    const result = await reviewCommand(
      {
        action: {
          executable: "/workspace/read",
          argv: ["notes"],
          cwd: "/workspace",
          environment: {},
        },
        callId: "storage-failure-command",
        execution,
        authorization: {
          status: "allowed",
          userApprovalRequired: false,
          authorizedScope: ["read notes"],
          evidence: [],
        },
        context: {
          userRequest: "Read notes",
          taskObjective: "Read notes",
          priorHistory: [],
          localEvidence: [],
          agentRationale: "Read notes",
        },
        contextAvailable: true,
        selection: {
          ...selection("openai-responses"),
          credentialReference: "reviewer",
          modelReference: "reviewer-model",
        },
        criteria: { maximumRisk: "low" },
        bindings,
        signal: new AbortController().signal,
      },
      { chat: (selected, input) => backend(selected, { ...input, accounting }) },
    );
    expect(result).toMatchObject({
      status: "reviewed",
      decision: "allow",
      modelReference: "reviewer-model",
    });
    expect(dispatched).toBe(1);
    const read = readSubmissionUsage({
      scope,
      profileId: execution.profileId,
      submission: await f.journal.readSubmission(scope),
      store: f.store,
      classify: () => undefined,
    });
    expect(read.calls[0]).toMatchObject({
      outcome: "completed",
      usageStatus: "unknown",
      reviewer: null,
    });
    await f.journal.close();
    await expect(
      backend(selection("openai-responses"), { ...request(), accounting }),
    ).rejects.toThrow("journal worker is not open");
    expect(dispatched).toBe(1);
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});

it("RuntimeCommandExecutionOwner injects accounting under real admitted scope for a supported reviewer deny without command execution", async () => {
  const f = await fixture();
  try {
    const ownerProfileId = "owner-session";
    const profiles = new ProfileDraftCatalog({
      profiles: new Map<string, ProfileEntry>([
        [
          ownerProfileId,
          {
            status: "available",
            definition: {
              id: ownerProfileId,
              displayName: "Reviewer test",
              revision: "saved:review",
              sections: { appearance: { local: { theme: "day" } } },
            },
          },
        ],
      ]),
      schemas: {
        authReferences: { kind: "object", fields: {} },
        appearance: { kind: "object", fields: { theme: { kind: "string", required: true } } },
        permissionRequests: { kind: "object", fields: {} },
        pluginConfiguration: { kind: "namespaces" },
      },
      builtin: {
        revision: "builtin:review",
        sections: {
          authReferences: {},
          appearance: { theme: "default" },
          permissionRequests: {},
          pluginConfiguration: {},
        },
      },
      bindings: { credential: new Set(), model: new Set() },
    });
    const files = new RuntimeFileExecutionOwner({
      workspaceRoot: f.workspaceDirectory,
      policy: { grants: [] },
      owner: {
        requestEdit: async () => undefined,
        isRevoked: () => false,
        isRevokedNow: () => false,
      },
      profiles,
      journal: f.journal,
    });
    const ownerScope = {
      ...scope,
      identity: { ...scope.identity, sessionId: ownerProfileId },
      submissionId: "owner-submission",
    };
    const admitted = await files.submit({
      scope: ownerScope,
      profileId: ownerProfileId,
      message: { text: "Inspect the requested notes." },
    });
    if (admitted.status !== "admitted") throw new Error("missing real command admission");
    await appendAdmittedUserMessage(f.journal, admitted);
    const requestId = "owner-coding-request";
    await f.journal.conversation.captureRequestCut({
      ...ownerScope,
      profileId: ownerProfileId,
      requestId,
      providerId: "responses",
      accountBindingId: "synthetic-coding-binding",
    });
    let reply = "";
    let requests = 0;
    let fallbacks = 0;
    const backend = createSupportedChatJudgeBackend({
      resolveCredential: async () => ({
        accountId: "synthetic-review-account",
        apiKey: "synthetic-review-secret",
      }),
      fetcher: async () => {
        requests++;
        return wire("openai-responses", reply);
      },
    });
    const executable = realpathSync(process.execPath);
    const owner = new RuntimeCommandExecutionOwner({
      workspaceRoot: f.workspaceDirectory,
      originalsDirectory: join(f.stateDirectory, "originals"),
      policy: { grants: [{ id: "review-test-grant", executable, directory: "." }] },
    });
    const executor = owner.createTurnExecutor({
      admitted,
      journal: f.journal,
      usageReceipts: f.store,
      approval: {
        mode: "auto-approve",
        reviewer: selection("openai-responses"),
        criteria: { maximumRisk: "low" },
      },
      requestUserApproval: (input) => {
        fallbacks++;
        return { status: "denied", binding: input.bindings.decision };
      },
      reviewBackends: {
        chat: (selected, input) => {
          reply = JSON.stringify({
            bindings: input.bindings,
            risk: "low",
            authorization: "within-scope",
            decision: "deny",
            rationale: "Do not run this command.",
          });
          return backend(selected, input);
        },
      },
    });
    const result = await executor.execute({
      requestId,
      call: {
        kind: "command",
        callId: "never-dispatched-command",
        executable,
        argv: ["--version"],
        cwd: ".",
        why: "Inspect the requested notes.",
      },
    });
    expect(result).toMatchObject({ status: "denied" });
    expect([requests, fallbacks]).toEqual([1, 0]);
    const submission = await f.journal.readSubmission(ownerScope);
    expect(
      submission?.effects.some((effect) => effect.effectId === "never-dispatched-command"),
    ).toBe(false);
    const read = readSubmissionUsage({
      scope: ownerScope,
      profileId: ownerProfileId,
      submission,
      store: f.store,
      classify: () => undefined,
    });
    expect(read.calls).toHaveLength(1);
    expect(parseUsageReadback(read)).toEqual(read);
    expect(read.calls[0]).toMatchObject({
      outcome: "completed",
      usageStatus: "available",
      reviewer: { modelReference: "exact-selected-review-model" },
      call: { inputTokens: 17 },
    });
  } finally {
    await f.journal.close();
    rmSync(f.directory, { recursive: true, force: true });
  }
});
