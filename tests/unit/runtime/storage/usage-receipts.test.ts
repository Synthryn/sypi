import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal, type OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  openUsageReceiptStore,
  readSubmissionUsage,
} from "../../../../packages/runtime/src/storage/usage-receipts.ts";
import { createReviewerAccounting } from "../../../../packages/runtime/src/usage/reviewer.ts";
import {
  parseUsageReadback,
  reportedUsage,
  settleProviderUsage,
  type UsageObservation,
} from "../../../../packages/runtime/src/usage/reported.ts";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

const classify = (effectId: string) =>
  /^native-request-[1-3]$/u.test(effectId)
    ? { provider: "responses" as const, request: Number(effectId.slice(-1)) }
    : undefined;

it("reviewer metadata retains selected model after settings changes and refuses missing corrupt attribution", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-review-attribution-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
    clientId: "client",
    submissionId: "submission",
  };
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    await journal.admit({ scope, payload: { text: "review" } });
    const store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const selected = {
      backend: "chat-judge" as const,
      providerReference: "openai-responses" as const,
      credentialReference: "synthetic-credential",
      modelReference: "original-review-model",
    };
    const attempt = await createReviewerAccounting({
      journal,
      scope,
      execution: { profileId: "profile", runId: "run", generation: "1", configRevision: "before" },
      callId: "command",
      store,
    }).begin(selected);
    selected.modelReference = "new-profile-model";
    await attempt.completed({ status: "completed" });
    await journal.close();
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    const submission = await journal.readSubmission(scope);
    const read = () =>
      readSubmissionUsage({
        scope,
        profileId: "profile",
        submission,
        store: openUsageReceiptStore({ stateDirectory, workspaceDirectory }),
        classify,
      });
    expect(read().calls[0]).toMatchObject({
      usageStatus: "unknown",
      reviewer: { modelReference: "original-review-model" },
    });
    const receiptDirectory = join(stateDirectory, "usage-receipts");
    const filename = required(
      readdirSync(receiptDirectory).find((name) => name.endsWith(".reviewer.json")),
      "reviewer metadata",
    );
    const path = join(receiptDirectory, filename);
    const bytes = readFileSync(path, "utf8");
    expect(bytes).not.toContain("synthetic-credential");
    unlinkSync(path);
    expect(read().calls[0]).toMatchObject({ usageStatus: "unknown", reviewer: null });
    writeFileSync(path, bytes.replace("original-review-model", "forged-review-model"), {
      mode: 0o600,
    });
    expect(read().calls[0]).toMatchObject({ usageStatus: "unavailable", reviewer: null });
    writeFileSync(path, bytes, { mode: 0o600 });
    const effect = required(submission?.effects[0], "reviewer effect");
    const metadata = store.readReviewer?.(scope, effect);
    if (metadata?.status !== "present") throw new Error("missing verified reviewer metadata");
    const previous = metadata.attempt;
    const reordered = {
      modelReference: previous.modelReference,
      providerReference: previous.providerReference,
      provider: previous.provider,
      execution: {
        configRevision: previous.execution.configRevision,
        generation: previous.execution.generation,
        runId: previous.execution.runId,
        profileId: previous.execution.profileId,
      },
      callId: previous.callId,
      operationDigest: previous.operationDigest,
      intentSequence: previous.intentSequence,
      effectId: previous.effectId,
      scope: {
        submissionId: previous.scope.submissionId,
        clientId: previous.scope.clientId,
        identity: {
          sessionId: previous.scope.identity.sessionId,
          historyId: previous.scope.identity.historyId,
          runtimeId: previous.scope.identity.runtimeId,
        },
      },
    };
    expect(() => store.recordReviewer?.(reordered)).not.toThrow();
    const reorderedBytes = JSON.stringify({
      schemaVersion: 1,
      ...reordered,
      kind: "reviewer-attempt",
    });
    writeFileSync(path, reorderedBytes, { mode: 0o600 });
    expect(() =>
      openUsageReceiptStore({ stateDirectory, workspaceDirectory }).recordReviewer?.(previous),
    ).not.toThrow();
    expect(read().calls[0]).toMatchObject({
      usageStatus: "unknown",
      reviewer: { modelReference: "original-review-model" },
    });
    expect(() =>
      store.recordReviewer?.({ ...metadata.attempt, modelReference: "conflicting-model" }),
    ).toThrow("reviewer usage metadata conflict");
    expect(readFileSync(path, "utf8")).toBe(reorderedBytes);
    expect(read().calls[0]).toMatchObject({ usageStatus: "unavailable", reviewer: null });
  } finally {
    await journal?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("provider usage receipts preserve known outcomes across restart and storage gaps", async () => {
  const temporary = mkdtempSync(join(realpathSync(tmpdir()), "sypi-usage-store-"));
  const stateDirectory = join(temporary, "state");
  const workspaceDirectory = join(temporary, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const scope = {
    identity: {
      runtimeId: "usage-runtime",
      historyId: "usage-history",
      sessionId: "usage-profile",
    },
    clientId: "private-user",
    submissionId: "usage-submission",
  };
  let journal: OpenJournal | undefined;
  try {
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    await journal.admit({
      scope,
      payload: { text: "synthetic prompt must not enter usage files" },
    });
    let store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const observations: UsageObservation[] = [];
    for (const [index, outcome] of (["completed", "failed", "cancelled"] as const).entries()) {
      const effectId = `native-request-${index + 1}`;
      await journal.recordIntent(scope, effectId, { request: index + 1 });
      const call = reportedUsage("responses", index + 1, {
        usage: {
          input_tokens: 17,
          output_tokens: 0,
          secret: "discard-private-key",
          total_tokens: -1,
        },
      });
      let newNormalizations = 0;
      let newRecordings = 0;
      const result = await settleProviderUsage({
        journal,
        scope,
        effectId,
        outcome,
        call: () => {
          newNormalizations++;
          return call;
        },
        recordUsage: (observation) => {
          newRecordings++;
          observations.push(observation);
          store.record(observation);
        },
      });
      expect(result.created).toBe(true);
      expect(newNormalizations).toBe(1);
      expect(newRecordings).toBe(1);
      let duplicateNormalizations = 0;
      let duplicateRecordings = 0;
      const duplicate = await settleProviderUsage({
        journal,
        scope,
        effectId,
        outcome,
        call: () => {
          duplicateNormalizations++;
          return call;
        },
        recordUsage: () => {
          duplicateRecordings++;
        },
      });
      expect(duplicate.created).toBe(false);
      expect(duplicateNormalizations).toBe(0);
      expect(duplicateRecordings).toBe(0);
      expect(duplicate.effect).toEqual(result.effect);
      expect(duplicate.sequence).toBe(result.sequence);
    }
    const first = required(observations[0], "first usage observation");
    store.record(first);
    const directory = join(stateDirectory, "usage-receipts");
    const files = readdirSync(directory).filter((file) => file.endsWith(".json"));
    expect(files).toHaveLength(3);
    for (const file of files) {
      const bytes = readFileSync(join(directory, file), "utf8");
      expect(bytes).not.toContain("discard-private-key");
      expect(bytes).not.toContain("synthetic prompt");
    }
    const firstPath = required(
      files
        .map((file) => join(directory, file))
        .find((path) => {
          const receipt: unknown = JSON.parse(readFileSync(path, "utf8"));
          return (
            receipt !== null &&
            typeof receipt === "object" &&
            "effectId" in receipt &&
            receipt.effectId === first.effectId
          );
        }),
      "first receipt path",
    );
    const original = readFileSync(firstPath, "utf8");
    expect(() =>
      store.record({
        ...first,
        call: reportedUsage("responses", 1, { usage: { input_tokens: 99 } }),
      }),
    ).toThrow("provider usage receipt conflict");
    expect(readFileSync(firstPath, "utf8")).toBe(original);
    expect(store.read(first).status).toBe("unavailable");
    await journal.close();
    journal = await openJournal(join(stateDirectory, "journal.sqlite"));
    store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const reopenedJournal = journal;
    const read = async () =>
      readSubmissionUsage({
        scope,
        profileId: "usage-profile",
        submission: await reopenedJournal.readSubmission(scope),
        store,
        classify,
      });
    const restored = await read();
    expect(restored.status).toBe("available");
    expect(restored.calls.map((call) => call.outcome)).toEqual([
      "completed",
      "failed",
      "cancelled",
    ]);
    expect(required(restored.calls[0], "restored first call").call).toMatchObject({
      inputTokens: 17,
      outputTokens: 0,
      totalTokens: null,
    });
    expect(parseUsageReadback(restored)).toEqual(restored);
    expect(store.read({ ...first, resultSequence: "999" }).status).toBe("unavailable");
    expect(store.read({ ...first, scope: { ...scope, clientId: "other-user" } }).status).toBe(
      "unknown",
    );
    writeFileSync(firstPath, "{corrupt", { mode: 0o600 });
    expect((await read()).status).toBe("unavailable");
    expect(() => store.record(first)).toThrow(
      /Expected property name or '\}' in JSON at position 1/u,
    );
    expect(readFileSync(firstPath, "utf8")).toBe("{corrupt");
    writeFileSync(firstPath, original);
    chmodSync(firstPath, 0o644);
    expect(store.read(first).status).toBe("unavailable");
    chmodSync(firstPath, 0o600);
    unlinkSync(firstPath);
    symlinkSync(join(temporary, "not-a-receipt"), firstPath);
    expect(store.read(first).status).toBe("unavailable");
    unlinkSync(firstPath);
    expect((await read()).status).toBe("unknown");
    const before = required(await journal.readSubmission(scope), "submission before write failure");
    await journal.recordIntent(scope, "usage-write-failure", { request: 4 });
    chmodSync(directory, 0o755);
    const failedWrite = await settleProviderUsage({
      journal,
      scope,
      effectId: "usage-write-failure",
      outcome: "completed",
      call: reportedUsage("responses", 4, {}),
      recordUsage: (observation) => store.record(observation),
    });
    chmodSync(directory, 0o700);
    expect(failedWrite.created).toBe(true);
    const after = required(await journal.readSubmission(scope), "submission after write failure");
    expect(after.effects.slice(0, 3)).toEqual(before.effects);
    expect(required(after.effects[3], "known effect after usage write failure")).toMatchObject({
      outcome: "completed",
      resultSequence: failedWrite.sequence,
    });
    const empty = readSubmissionUsage({
      scope,
      profileId: "usage-profile",
      submission: after,
      store,
      classify: () => undefined,
    });
    expect(empty).toMatchObject({ status: "unknown", calls: [] });
  } finally {
    await journal?.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it("reported spend survives receipt storage without turning missing or invalid costs into zero", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-spend-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    for (const [index, cost] of [0.00012, 0, undefined, null, -1, "0.5", Infinity].entries()) {
      const observation: UsageObservation = {
        scope: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
          clientId: "client",
          submissionId: "submission",
        },
        effectId: `spend-${index}`,
        resultSequence: "2",
        call: reportedUsage("chat-completions", index + 1, {
          provider: "openrouter-chat-completions",
          usage: { prompt_tokens: 12, ...(cost === undefined ? {} : { cost }) },
        }),
      };
      openUsageReceiptStore({ stateDirectory, workspaceDirectory }).record(observation);
      const read = openUsageReceiptStore({ stateDirectory, workspaceDirectory }).read(observation);
      expect(read.status).toBe("present");
      if (read.status !== "present") throw new Error("missing saved spend");
      expect(read.call.costUsd ?? null).toBe(
        typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("incomplete adapter responses retain validated USD spend through persistence", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-incomplete-spend-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  try {
    for (const finishReason of ["length", "content_filter"]) {
      const result = await requestChatCompletions(
        {
          selection: { accountId: "account", apiKey: "synthetic-key", model: "test-model" },
          service: "openrouter",
          openrouter: { only: ["anthropic"], dataCollection: "deny", allowFallbacks: false },
          body: { messages: [{ role: "user", content: "Hello" }] },
        },
        async () =>
          new Response(
            JSON.stringify({
              id: "completion",
              object: "chat.completion",
              created: 1_800_000_000,
              model: "test-model",
              system_fingerprint: null,
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "Partial" },
                  finish_reason: finishReason,
                },
              ],
              usage: {
                prompt_tokens: 12,
                completion_tokens: 2,
                total_tokens: 14,
                cost: 0.00012,
                private_metadata: "not retained",
              },
            }),
            { headers: { "content-type": "application/json" } },
          ),
      );
      expect(result.status).toBe("incomplete");
      expect(result.usage).not.toHaveProperty("private_metadata");
      const observation: UsageObservation = {
        scope: {
          identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
          clientId: "client",
          submissionId: "submission",
        },
        effectId: finishReason,
        resultSequence: "2",
        call: reportedUsage("chat-completions", 1, result),
      };
      openUsageReceiptStore({ stateDirectory, workspaceDirectory }).record(observation);
      const read = openUsageReceiptStore({ stateDirectory, workspaceDirectory }).read(observation);
      expect(read.status).toBe("present");
      if (read.status !== "present") throw new Error("missing incomplete spend");
      expect(read.call.costUsd).toBe(0.00012);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("counts the model call that summarized the context", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "sypi-summary-usage-"));
  const stateDirectory = join(directory, "state");
  const workspaceDirectory = join(directory, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspaceDirectory, { mode: 0o700 });
  const scope = {
    identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
    clientId: "client",
    submissionId: "submission",
  };
  try {
    const store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    const effectId = "context-summary:plan";
    const call = reportedUsage("messages", 1, { usage: { input_tokens: 900, output_tokens: 80 } });
    store.record({ scope, effectId, resultSequence: "2", call });
    const readback = readSubmissionUsage({
      scope,
      profileId: "profile",
      submission: {
        scope,
        effects: [{ effectId, resultSequence: "2", outcome: "completed" }],
      } as unknown as Parameters<typeof readSubmissionUsage>[0]["submission"],
      store,
      classify,
    });
    expect(readback).toMatchObject({ status: "available", calls: [{ effectId, call }] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
