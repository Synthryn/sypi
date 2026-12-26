import { reduceToLegacyJournalV1 } from "../../../helpers/legacy-journal.ts";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { captureConversationCut } from "../../../../packages/runtime/src/storage/journal/conversation-cut.ts";
import {
  JournalConflictError,
  openJournal,
  type ConversationScope,
  type JournalScope,
  type QueueJournal,
} from "../../../../packages/runtime/src/storage/journal.ts";

const identity = { runtimeId: "runtime-1", historyId: "history-1", sessionId: "session-1" };

function journalScope(scope: ConversationScope): JournalScope {
  return {
    identity: scope.identity,
    clientId: scope.clientId,
    submissionId: scope.submissionId,
  };
}

function conversationScope(submissionId: string, profileId = "profile-a"): ConversationScope {
  return { identity, clientId: "client-1", submissionId, profileId };
}

it("conversation records preserve exact provenance and immutable request cuts", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-conversation-records-"));
  const databasePath = join(root, "journal.sqlite");
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(databasePath);
    const predecessor = conversationScope("submission-a");
    const predecessorScope = journalScope(predecessor);
    await journal.admit({
      scope: predecessorScope,
      payload: { profileId: "profile-a", text: "first" },
    });
    await journal.recordIntent(predecessorScope, "effect-a", { kind: "completed-tool" });
    await journal.recordResult(predecessorScope, "effect-a", "completed");
    const priorJournalSequence = await journal.lastSequence();
    await journal.close();
    journal = undefined;

    // Model an existing supported journal from before the additive conversation tables existed.
    reduceToLegacyJournalV1(databasePath);

    journal = await openJournal(databasePath);
    expect(await journal.lastSequence()).toBe(priorJournalSequence);
    expect(await journal.readSubmission(predecessorScope)).toMatchObject({
      scope: predecessorScope,
      admissionSequence: "1",
      effects: [{ effectId: "effect-a", outcome: "completed" }],
    });

    await journal.conversation.appendRecord({
      ...predecessor,
      recordId: "user-a",
      kind: "user-message",
      content: { text: "first" },
    });
    await journal.recordIntent(predecessorScope, "effect-a-active", { kind: "active-tool" });
    const current = conversationScope("submission-b");
    const later = conversationScope("submission-c", "profile-b");
    const isolated = {
      ...conversationScope("submission-isolated", "profile-b"),
      identity: { ...identity, sessionId: "session-2" },
    };
    await journal.admit({
      scope: journalScope(current),
      payload: { profileId: "profile-a", text: "second" },
    });
    await journal.conversation.appendRecord({
      ...current,
      recordId: "user-b",
      kind: "user-message",
      content: { text: "second" },
    });
    await journal.admit({
      scope: journalScope(isolated),
      payload: { profileId: "profile-b", text: "isolated" },
    });
    await journal.conversation.appendRecord({
      ...isolated,
      recordId: "user-isolated",
      kind: "user-message",
      content: { text: "isolated" },
    });
    await journal.conversation.appendRecord({
      ...isolated,
      recordId: "assistant-isolated",
      kind: "assistant-message",
      content: { text: "isolated reply" },
      provider: { providerId: "provider-two", accountBindingId: "account-binding-two" },
    });
    expect(await journal.conversation.completeSubmission(isolated)).toBe(true);
    await journal.admit({
      scope: journalScope(later),
      payload: { profileId: "profile-b", text: "later" },
    });
    await journal.conversation.appendRecord({
      ...later,
      recordId: "user-c",
      kind: "user-message",
      content: { text: "later" },
    });
    const firstCutInput = {
      ...current,
      requestId: "provider-request-1",
      providerId: "provider-one",
      accountBindingId: "account-binding-one",
    };
    await expect(journal.conversation.completeSubmission(predecessor)).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    await expect(journal.conversation.captureRequestCut(firstCutInput)).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    await journal.recordResult(predecessorScope, "effect-a-active", "completed");
    await journal.conversation.appendRecord({
      ...predecessor,
      recordId: "tool-a",
      kind: "tool-result",
      effectId: "effect-a-active",
      content: { result: "first tool finished" },
    });

    const opaqueHistory = {
      parts: [
        { type: "opaque-block", id: "block-a", bytes: [0, 17, 255] },
        { type: "signature", value: "original-provider-value" },
      ],
    };
    const predecessorReply = await journal.conversation.appendRecord({
      ...predecessor,
      recordId: "assistant-a",
      kind: "assistant-message",
      content: { text: "first reply" },
      provider: {
        providerId: "provider-one",
        accountBindingId: "account-binding-one",
        opaque: opaqueHistory,
      },
    });
    expect({
      kind: predecessorReply.kind,
      content: predecessorReply.content,
      provider: predecessorReply.provider ?? null,
    }).toEqual({
      kind: "assistant-message",
      content: { text: "first reply" },
      provider: {
        providerId: "provider-one",
        accountBindingId: "account-binding-one",
        opaque: opaqueHistory,
      },
    });
    await expect(
      journal.conversation.appendRecord({
        ...predecessor,
        recordId: "assistant-a",
        kind: "assistant-message",
        content: { text: "changed reply" },
        provider: { providerId: "provider-one", accountBindingId: "account-binding-one" },
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    await expect(
      journal.conversation.appendRecord({
        ...predecessor,
        recordId: "credential-shaped-record",
        kind: "assistant-message",
        content: { text: "never persisted" },
        provider: {
          providerId: "provider-one",
          accountBindingId: "account-binding-one",
          opaque: opaqueHistory,
          apiKey: "not-a-credential",
        } as unknown as {
          providerId: string;
          accountBindingId: string;
          opaque: typeof opaqueHistory;
        },
      }),
    ).rejects.toThrow("conversation provider binding is invalid");
    expect(await journal.conversation.completeSubmission(predecessor)).toBe(true);
    expect(await journal.conversation.completeSubmission(predecessor)).toBe(false);
    const completedIntentReplay = await journal.recordIntent(predecessorScope, "effect-a", {
      kind: "completed-tool",
    });
    expect(completedIntentReplay).toMatchObject({
      created: false,
      sequence: "2",
      effect: { effectId: "effect-a", outcome: "completed" },
    });
    await expect(
      journal.recordIntent(predecessorScope, "effect-after-completion", { kind: "new-tool" }),
    ).rejects.toBeInstanceOf(JournalConflictError);

    const firstCut = await journal.conversation.captureRequestCut(firstCutInput);
    expect([firstCut.providerId, firstCut.accountBindingId]).toStrictEqual([
      "provider-one",
      "account-binding-one",
    ]);
    expect(
      firstCut.records.map(({ recordId, kind, content, effectId, provider }) => ({
        recordId,
        kind,
        content,
        effectId: effectId ?? null,
        provider: provider ?? null,
      })),
    ).toEqual([
      {
        recordId: "user-a",
        kind: "user-message",
        content: { text: "first" },
        effectId: null,
        provider: null,
      },
      {
        recordId: "tool-a",
        kind: "tool-result",
        content: { result: "first tool finished" },
        effectId: "effect-a-active",
        provider: null,
      },
      {
        recordId: "assistant-a",
        kind: "assistant-message",
        content: { text: "first reply" },
        effectId: null,
        provider: {
          providerId: "provider-one",
          accountBindingId: "account-binding-one",
          opaque: opaqueHistory,
        },
      },
      {
        recordId: "user-b",
        kind: "user-message",
        content: { text: "second" },
        effectId: null,
        provider: null,
      },
    ]);

    await journal.recordIntent(journalScope(current), "effect-b", { kind: "pending-tool" });
    await expect(
      journal.conversation.appendRecord({
        ...current,
        recordId: "tool-b",
        kind: "tool-result",
        effectId: "effect-b",
        content: { result: "unknown" },
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    await expect(journal.conversation.completeSubmission(current)).rejects.toBeInstanceOf(
      JournalConflictError,
    );
    await expect(
      journal.conversation.captureRequestCut({ ...firstCutInput, requestId: "provider-request-2" }),
    ).rejects.toBeInstanceOf(JournalConflictError);

    await journal.recordResult(journalScope(current), "effect-b", "completed");
    await journal.conversation.appendRecord({
      ...current,
      recordId: "tool-b",
      kind: "tool-result",
      effectId: "effect-b",
      content: { result: "known" },
    });
    const secondCutInput = { ...firstCutInput, requestId: "provider-request-2" };
    const secondCut = await journal.conversation.captureRequestCut(secondCutInput);
    expect(
      secondCut.records.map(({ submissionId, recordId, kind, content, effectId }) => [
        submissionId,
        recordId,
        kind,
        content,
        effectId ?? null,
      ]),
    ).toEqual([
      ["submission-a", "user-a", "user-message", { text: "first" }, null],
      [
        "submission-a",
        "tool-a",
        "tool-result",
        { result: "first tool finished" },
        "effect-a-active",
      ],
      ["submission-a", "assistant-a", "assistant-message", { text: "first reply" }, null],
      ["submission-b", "user-b", "user-message", { text: "second" }, null],
      ["submission-b", "tool-b", "tool-result", { result: "known" }, "effect-b"],
    ]);
    await expect(
      journal.conversation.captureRequestCut({
        ...secondCutInput,
        accountBindingId: "different-account-binding",
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);

    await journal.conversation.appendRecord({
      ...current,
      recordId: "assistant-b-followup",
      kind: "assistant-message",
      content: { text: "continued" },
      provider: { providerId: "provider-one", accountBindingId: "account-binding-one" },
    });
    expect(await journal.conversation.captureRequestCut(secondCutInput)).toStrictEqual(secondCut);
    const thirdCut = await journal.conversation.captureRequestCut({
      ...firstCutInput,
      requestId: "provider-request-3",
    });
    const finalReply = thirdCut.records.at(-1);
    expect(finalReply && { kind: finalReply.kind, content: finalReply.content }).toEqual({
      kind: "assistant-message",
      content: { text: "continued" },
    });
    expect(await journal.conversation.completeSubmission(current)).toBe(true);

    const laterCut = await journal.conversation.captureRequestCut({
      ...later,
      requestId: "provider-request-c",
      providerId: "provider-two",
      accountBindingId: "account-binding-two",
    });
    expect([laterCut.providerId, laterCut.accountBindingId]).toStrictEqual([
      "provider-two",
      "account-binding-two",
    ]);
    expect(laterCut.records.find(({ recordId }) => recordId === "assistant-a")?.provider).toEqual({
      providerId: "provider-one",
      accountBindingId: "account-binding-one",
      opaque: opaqueHistory,
    });
    expect(
      laterCut.records.map(({ submissionId, profileId, recordId }) => [
        submissionId,
        profileId,
        recordId,
      ]),
    ).toStrictEqual([
      ["submission-a", "profile-a", "user-a"],
      ["submission-a", "profile-a", "tool-a"],
      ["submission-a", "profile-a", "assistant-a"],
      ["submission-b", "profile-a", "user-b"],
      ["submission-b", "profile-a", "tool-b"],
      ["submission-b", "profile-a", "assistant-b-followup"],
      ["submission-c", "profile-b", "user-c"],
    ]);

    await journal.close();
    journal = await openJournal(databasePath);
    expect(await journal.conversation.readRequestCut(current, "provider-request-1")).toStrictEqual(
      firstCut,
    );
    expect(await journal.conversation.readRequestCut(current, "provider-request-2")).toStrictEqual(
      secondCut,
    );
    expect(await journal.conversation.readRequestCut(later, "provider-request-c")).toStrictEqual(
      laterCut,
    );
    expect(await journal.readSubmission(predecessorScope)).toMatchObject({
      admissionSequence: "1",
      effects: [
        { effectId: "effect-a", outcome: "completed" },
        { effectId: "effect-a-active", outcome: "completed" },
      ],
    });
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it.each(["unknown-effect", "intent-only", "running-only", "completed"] as const)(
  "resuming an overtaken submission after restart respects its %s predecessor",
  async (outcome) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-conversation-dispatch-order-"));
    const path = join(root, "journal.sqlite");
    let journal: QueueJournal | undefined;
    try {
      journal = await openJournal(path);
      const paused = conversationScope("paused-a");
      const overtaking = { ...conversationScope("overtaking-b"), clientId: "client-2" };
      const enqueue = {
        profileId: paused.profileId,
        message: { text: "queued before Stop" },
        selectionRevision: "selection:1",
        references: {},
      };
      const admission = await journal.admit({ scope: paused, payload: {}, enqueue });
      const suspended = await journal.transitionQueue({
        scope: paused,
        expectedVersion: admission.sequence,
        state: "suspended",
      });
      const later = await journal.admit({
        scope: overtaking,
        payload: {},
        ...(outcome === "intent-only" ? {} : { enqueue }),
      });
      let runningVersion = later.sequence;
      if (outcome !== "intent-only") {
        const running = await journal.transitionQueue({
          scope: overtaking,
          expectedVersion: later.sequence,
          state: "running",
        });
        runningVersion = running.version;
      }
      await journal.conversation.appendRecord({
        ...overtaking,
        recordId: "user-b",
        kind: "user-message",
        content: { text: "submitted after Stop" },
      });
      const binding = { providerId: "provider", accountBindingId: "account" };
      await journal.conversation.captureRequestCut({
        ...overtaking,
        ...binding,
        requestId: "request-b",
      });
      if (outcome !== "running-only")
        await journal.recordIntent(overtaking, "effect-b", { kind: "tool" });
      if (outcome === "completed") {
        await journal.recordResult(overtaking, "effect-b", "completed");
        await journal.conversation.appendRecord({
          ...overtaking,
          recordId: "assistant-b",
          kind: "assistant-message",
          content: { text: "B finished" },
          provider: binding,
        });
        await journal.conversation.completeSubmission(overtaking);
      }
      if (outcome !== "intent-only")
        await journal.transitionQueue({
          scope: overtaking,
          expectedVersion: runningVersion,
          state: outcome === "completed" ? "completed" : "failed",
        });
      await journal.close();
      journal = await openJournal(path);
      expect(await journal.readQueue(paused)).toMatchObject({
        state: "suspended",
        version: suspended.version,
      });
      const resumed = await journal.transitionQueue({
        scope: paused,
        expectedVersion: suspended.version,
        state: "queued",
        revalidated: true,
      });
      await journal.transitionQueue({
        scope: paused,
        expectedVersion: resumed.version,
        state: "running",
      });
      await journal.conversation.appendRecord({
        ...paused,
        recordId: "user-a",
        kind: "user-message",
        content: { text: "queued before Stop" },
      });
      const request = { ...paused, ...binding, requestId: "resumed-a" };
      const records = await journal.conversation.captureRequestCut(request).then(
        (cut) => cut.records.map(({ recordId }) => recordId),
        (error: unknown) => {
          if (!(error instanceof JournalConflictError)) throw error;
          return error.message;
        },
      );
      // Opening the journal closed the interrupted turn, so it blocks no later one. A submission
      // without a queue row was never a running turn and keeps the refusal.
      const released = outcome !== "intent-only";
      expect(records).toEqual(
        released
          ? outcome === "completed"
            ? ["user-b", "assistant-b", "user-a"]
            : ["user-b", "user-a"]
          : "conversation request cut is unavailable until every earlier submission completes",
      );
      const stored = await journal.conversation.readRequestCut(paused, request.requestId);
      expect(stored?.records.map(({ recordId }) => recordId)).toEqual(
        released
          ? outcome === "completed"
            ? ["user-b", "assistant-b", "user-a"]
            : ["user-b", "user-a"]
          : undefined,
      );
      expect(
        (await journal.readSubmission(overtaking))?.effects.map((effect) => effect.outcome),
      ).toEqual(outcome === "running-only" ? [] : [outcome === "completed" ? "completed" : null]);
      expect((await journal.readSubmission(paused))?.effects).toEqual([]);
    } finally {
      await journal?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("permission refusals persist without inventing file effects", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-conversation-refusal-"));
  const databasePath = join(root, "journal.sqlite");
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(databasePath);
    const scope = conversationScope("submission-refusal");
    const journalIdentity = journalScope(scope);
    await journal.admit({
      scope: journalIdentity,
      payload: { profileId: scope.profileId, text: "request" },
    });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user-refusal",
      kind: "user-message",
      content: { text: "request" },
    });

    const refusal = await journal.conversation.appendRecord({
      ...scope,
      recordId: "tool-result:call-denied",
      kind: "tool-result",
      effectId: "call-denied",
      content: { status: "denied", reason: "policy" },
    });
    expect({
      identity: refusal.identity,
      clientId: refusal.clientId,
      submissionId: refusal.submissionId,
      profileId: refusal.profileId,
      recordId: refusal.recordId,
      kind: refusal.kind,
      effectId: refusal.effectId,
      content: refusal.content,
    }).toEqual({
      identity,
      clientId: "client-1",
      submissionId: "submission-refusal",
      profileId: "profile-a",
      recordId: "tool-result:call-denied",
      kind: "tool-result",
      effectId: "call-denied",
      content: { status: "denied", reason: "policy" },
    });
    await expect(
      journal.recordIntent(journalIdentity, "call-denied", { kind: "managed-file-read" }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    await expect(
      journal.conversation.appendRecord({
        ...scope,
        recordId: "tool-result:call-stopped",
        kind: "tool-result",
        effectId: "call-stopped",
        content: { status: "denied", reason: "stopped" },
      }),
    ).resolves.toMatchObject({ content: { status: "denied", reason: "stopped" } });

    for (const [callId, result] of [
      [
        "call-unreceipted-completed",
        {
          status: "completed",
          operation: "read",
          text: "unreceipted",
          revision: `sha256:${"a".repeat(64)}`,
        },
      ],
      ["call-unreceipted-stale", { status: "stale", revision: `sha256:${"b".repeat(64)}` }],
      ["call-unreceipted-unknown", { status: "reconcile", reason: "result-unavailable" }],
      ["call-unreceipted-approval", { status: "denied", reason: "approval" }],
      ["call-unreceipted-other", { status: "denied", reason: "unlisted" }],
    ] as const) {
      await expect(
        journal.conversation.appendRecord({
          ...scope,
          recordId: `tool-result:${callId}`,
          kind: "tool-result",
          effectId: callId,
          content: result,
        }),
      ).rejects.toBeInstanceOf(JournalConflictError);
    }

    await journal.recordIntent(journalIdentity, "call-pending", { kind: "managed-file-edit" });
    await expect(
      journal.conversation.appendRecord({
        ...scope,
        recordId: "tool-result:call-pending",
        kind: "tool-result",
        effectId: "call-pending",
        content: { status: "denied", reason: "revoked" },
      }),
    ).rejects.toBeInstanceOf(JournalConflictError);
    await journal.recordResult(journalIdentity, "call-pending", "cancelled");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "tool-result:call-pending",
      kind: "tool-result",
      effectId: "call-pending",
      content: { status: "denied", reason: "revoked" },
    });

    await journal.recordIntent(journalIdentity, "call-permitted", { kind: "managed-file-read" });
    await journal.recordResult(journalIdentity, "call-permitted", "completed");
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "tool-result:call-permitted",
      kind: "tool-result",
      effectId: "call-permitted",
      content: {
        status: "completed",
        operation: "read",
        text: "permitted",
        revision: `sha256:${"c".repeat(64)}`,
      },
    });

    const request = {
      ...scope,
      requestId: "request-after-refusal",
      providerId: "provider-one",
      accountBindingId: "account-binding-one",
    };
    const captured = await journal.conversation.captureRequestCut(request);
    expect(
      captured.records.map(({ recordId, effectId, content }) => ({
        recordId,
        effectId: effectId ?? null,
        content,
      })),
    ).toEqual([
      { recordId: "user-refusal", effectId: null, content: { text: "request" } },
      {
        recordId: "tool-result:call-denied",
        effectId: "call-denied",
        content: { status: "denied", reason: "policy" },
      },
      {
        recordId: "tool-result:call-stopped",
        effectId: "call-stopped",
        content: { status: "denied", reason: "stopped" },
      },
      {
        recordId: "tool-result:call-pending",
        effectId: "call-pending",
        content: { status: "denied", reason: "revoked" },
      },
      {
        recordId: "tool-result:call-permitted",
        effectId: "call-permitted",
        content: {
          status: "completed",
          operation: "read",
          text: "permitted",
          revision: `sha256:${"c".repeat(64)}`,
        },
      },
    ]);
    expect(
      (await journal.readSubmission(journalIdentity))?.effects.map(({ effectId }) => effectId),
    ).toEqual(["call-pending", "call-permitted"]);

    await journal.close();
    journal = await openJournal(databasePath);
    await expect(
      journal.conversation.readRequestCut(scope, "request-after-refusal"),
    ).resolves.toStrictEqual(captured);
    expect(
      (await journal.readSubmission(journalIdentity))?.effects.map(({ effectId }) => effectId),
    ).toEqual(["call-pending", "call-permitted"]);
  } finally {
    try {
      await journal?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

it("a policy refusal may carry a short reason for the model, but no other refusal or key may", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-conversation-refusal-detail-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  try {
    const scope = conversationScope("submission-refusal-detail");
    await journal.admit({
      scope: journalScope(scope),
      payload: { profileId: scope.profileId, text: "request" },
    });
    await journal.conversation.appendRecord({
      ...scope,
      recordId: "user-refusal-detail",
      kind: "user-message",
      content: { text: "request" },
    });
    const append = (callId: string, content: Record<string, string>) =>
      journal.conversation.appendRecord({
        ...scope,
        recordId: `tool-result:${callId}`,
        kind: "tool-result",
        effectId: callId,
        content,
      });
    const explained = { status: "denied", reason: "policy", detail: "matches a deny pattern" };
    await expect(append("call-explained", explained)).resolves.toMatchObject({
      content: explained,
    });
    await expect(
      append("call-longest", { status: "denied", reason: "policy", detail: "é".repeat(2048) }),
    ).resolves.toMatchObject({ content: { reason: "policy" } });
    for (const [callId, content] of [
      ["call-revoked-detail", { status: "denied", reason: "revoked", detail: "why" }],
      ["call-stopped-detail", { status: "denied", reason: "stopped", detail: "why" }],
      ["call-extra-key", { status: "denied", reason: "policy", detail: "why", note: "x" }],
      ["call-other-key", { status: "denied", reason: "policy", note: "x" }],
      ["call-too-long", { status: "denied", reason: "policy", detail: "é".repeat(2049) }],
      ["call-nul", { status: "denied", reason: "policy", detail: "a\0b" }],
    ] as const) {
      await expect(append(callId, content)).rejects.toBeInstanceOf(JournalConflictError);
    }
  } finally {
    await journal.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("completing a submission exempts only the named interrupted effect", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-conversation-interrupted-"));
  let journal: Awaited<ReturnType<typeof openJournal>> | undefined;
  try {
    journal = await openJournal(join(root, "journal.sqlite"));
    const blocked = conversationScope("submission-blocked");
    await journal.admit({
      scope: journalScope(blocked),
      payload: { profileId: "profile-a", text: "blocked" },
    });
    await journal.conversation.appendRecord({
      ...blocked,
      recordId: "user-blocked",
      kind: "user-message",
      content: { text: "blocked" },
    });
    await journal.recordIntent(journalScope(blocked), "model-request", { kind: "model" });
    await journal.recordIntent(journalScope(blocked), "tool-effect", { kind: "tool" });
    await expect(
      journal.conversation.completeSubmission(blocked, "model-request"),
    ).rejects.toBeInstanceOf(JournalConflictError);

    const stopped = conversationScope("submission-stopped");
    await journal.admit({
      scope: journalScope(stopped),
      payload: { profileId: "profile-a", text: "stopped" },
    });
    await journal.conversation.appendRecord({
      ...stopped,
      recordId: "user-stopped",
      kind: "user-message",
      content: { text: "stopped" },
    });
    await journal.recordIntent(journalScope(stopped), "model-request", { kind: "model" });
    expect(await journal.conversation.completeSubmission(stopped, "model-request")).toBe(true);
    const receipt = await journal.readSubmission(journalScope(stopped));
    expect(receipt?.effects).toHaveLength(1);
    expect(receipt?.effects[0]).toMatchObject({ effectId: "model-request", outcome: null });
  } finally {
    await journal?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("oversized planning refuses before materializing large record payloads", async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-cut-byte-bound-"));
  const path = join(root, "journal.sqlite");
  const scope = conversationScope("large-history");
  const journal = await openJournal(path);
  try {
    await journal.admit({ scope, payload: { text: "large history" } });
    for (let index = 0; index < 48; index++)
      await journal.conversation.appendRecord({
        ...scope,
        recordId: `large-${index}`,
        kind: index === 0 ? "user-message" : "assistant-message",
        content: { text: "small until the store is closed" },
        ...(index === 0
          ? {}
          : { provider: { providerId: "provider", accountBindingId: "account" } }),
      });
  } finally {
    await journal.close();
  }
  const database = new DatabaseSync(path);
  // Grown in one statement: one durable write each through the journal made this disk-bound.
  database
    .prepare("UPDATE conversation_records_v1 SET content_json = ?")
    .run(JSON.stringify({ text: "界".repeat(300_000) }));
  let rows = 0;
  let bytes = 0;
  const prepare = database.prepare.bind(database);
  const spy = vi.spyOn(database, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    vi.spyOn(statement, "all").mockImplementation((...parameters) => {
      const result = all(...parameters);
      for (const row of result) {
        if (typeof row["content_json"] !== "string") continue;
        rows++;
        bytes += Buffer.byteLength(row["content_json"]);
        if (typeof row["opaque_json"] === "string") bytes += Buffer.byteLength(row["opaque_json"]);
      }
      return result;
    });
    return statement;
  });
  try {
    expect(() =>
      captureConversationCut(database, {
        scope,
        requestId: "context-plan:large",
        providerId: "provider",
        accountBindingId: "account",
      }),
    ).toThrow("conversation request cut exceeds its byte limit");
    expect({ rows, bytes }).toEqual({ rows: 0, bytes: 0 });
    // The same path still admits a bounded cut instead of rejecting everything.
    database.prepare("DELETE FROM conversation_records_v1 WHERE kind = 'assistant-message'").run();
    const cut = captureConversationCut(database, {
      scope,
      requestId: "context-plan:bounded",
      providerId: "provider",
      accountBindingId: "account",
    });
    expect(cut.records).toHaveLength(1);
    expect(rows).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(4 * 1_048_576);
  } finally {
    spy.mockRestore();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  { effect: "call-1", closed: true },
  { effect: "__sypi_chat_completions_file_loop_round_1", closed: false },
  // A tool result that echoed the credential: the effect is settled, the turn is still fenced.
  { effect: "__sypi_credential_echo__", settled: true, closed: false },
  { effect: "call-1", settled: true, closed: true },
])("a restart closes a failed turn unless it is fenced %o", async ({ effect, settled, closed }) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-conversation-close-"));
  const path = join(root, "journal.sqlite");
  let journal: QueueJournal | undefined;
  try {
    journal = await openJournal(path);
    const binding = { providerId: "provider", accountBindingId: "account" };
    const begin = async (db: QueueJournal, id: string) => {
      const scope = conversationScope(id);
      const admitted = await db.admit({
        scope,
        payload: {},
        enqueue: {
          profileId: scope.profileId,
          message: { text: id },
          selectionRevision: "selection:1",
          references: {},
        },
      });
      const running = await db.transitionQueue({
        scope,
        expectedVersion: admitted.sequence,
        state: "running",
      });
      await db.conversation.appendRecord({
        ...scope,
        recordId: `user-${id}`,
        kind: "user-message",
        content: { text: id },
      });
      return { scope, running };
    };
    const first = await begin(journal, "first");
    // A provider round without a result is how a turn fenced for a credential echo is stored.
    await journal.recordIntent(first.scope, effect, { kind: "tool" });
    if (settled) await journal.recordResult(first.scope, effect, "completed");
    await journal.transitionQueue({
      scope: first.scope,
      expectedVersion: first.running.version,
      state: "failed",
    });
    await journal.close();
    journal = await openJournal(path);
    const next = await begin(journal, "next");
    const cut = await journal.conversation
      .captureRequestCut({ ...next.scope, ...binding, requestId: "r" })
      .then(
        () => true,
        (error: unknown) => !(error instanceof JournalConflictError),
      );
    expect(cut).toBe(closed);
  } finally {
    await journal?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
