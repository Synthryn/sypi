import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { assertJournalSchemaVersion } from "../../../../packages/runtime/src/storage/journal/schema.ts";
import {
  compactionDigest,
  type CompactionPlan,
} from "../../../../packages/runtime/src/storage/compaction.ts";

async function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-compaction-"));
  const databasePath = join(root, "journal.sqlite");
  const journal = await openJournal(databasePath);
  const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
  const prior = { identity, clientId: "client", submissionId: "prior", profileId: "profile" };
  const current = { ...prior, submissionId: "current" };
  await journal.admit({
    scope: { identity, clientId: "client", submissionId: "prior" },
    payload: { text: "first" },
  });
  const first = await journal.conversation.appendRecord({
    ...prior,
    recordId: "user-prior",
    kind: "user-message",
    content: { text: "first" },
  });
  await journal.conversation.completeSubmission(prior);
  await journal.admit({
    scope: { identity, clientId: "client", submissionId: "current" },
    payload: { text: "newest" },
  });
  const newest = await journal.conversation.appendRecord({
    ...current,
    recordId: "user-current",
    kind: "user-message",
    content: { text: "newest" },
  });
  const binding = { providerId: "provider", accountBindingId: "account" };
  const cut = await journal.conversation.captureRequestCut({
    ...current,
    ...binding,
    requestId: "old-request",
  });
  const plan: CompactionPlan = {
    id: "plan",
    scope: current,
    requestId: cut.requestId,
    sourceSequence: cut.sequence,
    parentId: null,
    method: "truncate",
    boundary: "next-request",
    ...binding,
    model: "selected-model",
    configRevision: "admitted-revision",
    sourceSequences: [first.sequence],
    retainedSequences: [newest.sequence],
    originalReferences: [],
    promptDigest: compactionDigest("canonical planning inputs"),
  };
  return { root, databasePath, journal, current, binding, cut, plan };
}

it("committed history cuts survive reopen without rewriting prior request projections", async () => {
  const f = await fixture();
  let journal = f.journal;
  try {
    await journal.compaction.appendAttempt({
      plan: f.plan,
      status: "approved",
      reason: "trusted once",
    });
    const text = "Derived older context";
    const checkpoint = {
      plan: f.plan,
      text,
      digest: compactionDigest(text),
      summaryEffectId: null,
    };
    expect(await journal.compaction.commit(checkpoint)).toEqual(checkpoint);
    const next = await journal.conversation.captureRequestCut({
      ...f.current,
      ...f.binding,
      requestId: "next-request",
    });
    expect(next.records.map((record) => record.recordId)).toEqual(["user-current"]);
    expect(next.checkpoint).toEqual(checkpoint);
    expect(await journal.conversation.readRequestCut(f.current, "old-request")).toEqual(f.cut);
    await journal.close();
    journal = await openJournal(f.databasePath);
    expect(await journal.compaction.latest(f.current)).toEqual(checkpoint);
    expect(await journal.conversation.readRequestCut(f.current, "next-request")).toEqual(next);
    expect(await journal.conversation.readRequestCut(f.current, "old-request")).toEqual(f.cut);
    expect(
      (await journal.compaction.attempts(f.current, f.plan.requestId)).map(
        (attempt) => attempt.status,
      ),
    ).toEqual(["approved", "committed"]);
  } finally {
    await journal.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("failed or stale compaction preserves the previous usable context", async () => {
  const f = await fixture();
  try {
    const text = "Derived context";
    const checkpoint = {
      plan: f.plan,
      text,
      digest: compactionDigest(text),
      summaryEffectId: null,
    };
    await expect(f.journal.compaction.commit(checkpoint)).rejects.toThrow("not authorized");
    await f.journal.compaction.appendAttempt({
      plan: f.plan,
      status: "approved",
      reason: "trusted once",
    });
    const empty = { ...checkpoint, text: "", digest: compactionDigest("") };
    await expect(f.journal.compaction.commit(empty)).rejects.toThrow(
      "invalid compaction checkpoint",
    );
    await f.journal.conversation.appendRecord({
      ...f.current,
      recordId: "later-assistant",
      kind: "assistant-message",
      provider: f.binding,
      content: { text: "changed context" },
    });
    await expect(f.journal.compaction.commit(checkpoint)).rejects.toThrow(
      "stale compaction source",
    );
    expect(await f.journal.compaction.latest(f.current)).toBeUndefined();
    expect(await f.journal.conversation.readRequestCut(f.current, "old-request")).toEqual(f.cut);
  } finally {
    await f.journal.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("next run checkpoints leave the creating run projection unchanged", async () => {
  const f = await fixture();
  try {
    const plan = { ...f.plan, boundary: "next-run" as const };
    await f.journal.compaction.appendAttempt({ plan, status: "approved", reason: "trusted once" });
    const text = "Older context";
    await f.journal.compaction.commit({
      plan,
      text,
      digest: compactionDigest(text),
      summaryEffectId: null,
    });
    const sameRun = await f.journal.conversation.captureRequestCut({
      ...f.current,
      ...f.binding,
      requestId: "same-run",
    });
    expect(sameRun.records).toEqual(f.cut.records);
    expect(sameRun.checkpoint).toBeUndefined();
    await f.journal.conversation.completeSubmission(f.current);
    const next = { ...f.current, submissionId: "next-run" };
    await f.journal.admit({
      scope: { identity: next.identity, clientId: next.clientId, submissionId: next.submissionId },
      payload: { text: "continue" },
    });
    await f.journal.conversation.appendRecord({
      ...next,
      recordId: "next-user",
      kind: "user-message",
      content: { text: "continue" },
    });
    const nextRun = await f.journal.conversation.captureRequestCut({
      ...next,
      ...f.binding,
      requestId: "next-run-request",
    });
    expect(nextRun.checkpoint?.plan.id).toBe(plan.id);
    expect(nextRun.records.map((record) => record.recordId)).toEqual(["user-current", "next-user"]);
    expect(() => assertJournalSchemaVersion("journal-candidate-v6-context", 5)).toThrow(
      "refusing downgrade",
    );
    expect(() => assertJournalSchemaVersion("journal-candidate-v7-future")).toThrow(
      "refusing downgrade",
    );
  } finally {
    await f.journal.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("compaction schema upgrades a v5 store and reopens without rewriting history", async () => {
  const f = await fixture();
  await f.journal.close();
  const legacy = new DatabaseSync(f.databasePath);
  try {
    legacy.exec(
      "DROP INDEX conversation_records_display_sequence_v9; DROP INDEX conversation_records_display_anchor_v9; DROP INDEX journal_queue_events_dispatch_v10; DROP INDEX journal_effects_dispatch_v10; DROP TABLE session_home_v2",
    );
    legacy.exec(
      "DROP TABLE session_catalogue_v1; DELETE FROM journal_meta WHERE key = 'session_catalogue_revision'; DROP TABLE journal_children_v7; DROP TABLE context_projections_v6; DROP TABLE context_attempts_v6; DROP TABLE context_checkpoints_v6; UPDATE journal_meta SET value = 'journal-candidate-v5-profile-settings' WHERE key = 'format';",
    );
  } finally {
    legacy.close();
  }
  let journal = await openJournal(f.databasePath);
  try {
    expect(await journal.conversation.readRequestCut(f.current, "old-request")).toEqual(f.cut);
    expect(await journal.compaction.latest(f.current)).toBeUndefined();
    await journal.close();
    journal = await openJournal(f.databasePath);
    expect(await journal.conversation.readRequestCut(f.current, "old-request")).toEqual(f.cut);
    expect(await journal.compaction.attempts(f.current, f.plan.requestId)).toEqual([]);
  } finally {
    await journal.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
