import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  compactionDigest,
  type CompactionPlan,
} from "../../../../packages/runtime/src/storage/compaction.ts";
import { SUMMARY_TURN } from "../../../../packages/runtime/src/storage/session-context.ts";

const identity = { runtimeId: "runtime", historyId: "history", sessionId: "session" };
const binding = { providerId: "provider", accountBindingId: "account" };
const scope = (submissionId: string) => ({
  identity,
  clientId: "client",
  submissionId,
  profileId: "profile",
});

const turn = <T extends { readonly turn: string }>(blocks: readonly T[], id: string) =>
  blocks.find((block) => block.turn === id);

/** A compacted session: turn "prior" is summarised, "current" is retained, then it is finished. */
async function compacted() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-clear-summary-"));
  const journal = await openJournal(join(root, "journal.sqlite"));
  const say = async (id: string) => {
    await journal.admit({ scope: scope(id), payload: { text: id } });
    return journal.conversation.appendRecord({
      ...scope(id),
      recordId: `user-${id}`,
      kind: "user-message",
      content: { text: id },
    });
  };
  const first = await say("prior");
  await journal.conversation.completeSubmission(scope("prior"));
  const newest = await say("current");
  const cut = await journal.conversation.captureRequestCut({
    ...scope("current"),
    ...binding,
    requestId: "r0",
  });
  const plan: CompactionPlan = {
    id: "plan",
    scope: scope("current"),
    requestId: "r0",
    sourceSequence: cut.sequence,
    parentId: null,
    method: "truncate",
    boundary: "next-request",
    ...binding,
    model: "m",
    configRevision: "c",
    sourceSequences: [first.sequence],
    retainedSequences: [newest.sequence],
    originalReferences: [],
    promptDigest: compactionDigest("inputs"),
  };
  await journal.compaction.appendAttempt({ plan, status: "approved", reason: "once" });
  const text = "Summary of the early part";
  await journal.compaction.commit({
    plan,
    text,
    digest: compactionDigest(text),
    summaryEffectId: null,
  });
  await journal.conversation.completeSubmission(scope("current"));
  const next = async (id: string) => {
    await say(id);
    return journal.conversation.captureRequestCut({
      ...scope(id),
      ...binding,
      requestId: `request-${id}`,
    });
  };
  return { root, journal, next };
}

it("clear after a compaction sends no summary, while the control without clear still does", async () => {
  const f = await compacted();
  try {
    expect((await f.next("kept")).checkpoint?.text).toBe("Summary of the early part");
    await f.journal.conversation.completeSubmission(scope("kept"));
    expect(await f.journal.dropContext(identity, null)).toMatchObject({ ok: true });
    const after = await f.next("after-clear");
    expect(after.checkpoint).toBeUndefined();
    expect(after.records.map((record) => record.recordId)).toEqual(["user-after-clear"]);
    // Nothing is left to clear once cleared.
    await f.journal.conversation.completeSubmission(scope("after-clear"));
    const second = await f.journal.dropContext(identity, null);
    expect(second).toMatchObject({ ok: true, dropped: 1 });
    expect((await f.next("again")).checkpoint).toBeUndefined();
  } finally {
    await f.journal.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("the summary is a block that can be dropped alone, without bringing the summarised turns back", async () => {
  const f = await compacted();
  try {
    const before = await f.journal.readContextBlocks(identity);
    expect(before.find((block) => block.kind === "summary")).toMatchObject({
      turn: SUMMARY_TURN,
      droppable: true,
      dropped: false,
    });
    // The viewer agrees with the request: the summarised turn is out, the retained one is in.
    expect(turn(before, "prior")).toMatchObject({ dropped: true, droppable: false });
    expect(turn(before, "current")).toMatchObject({ dropped: false, droppable: true });
    expect(await f.journal.dropContext(identity, SUMMARY_TURN)).toEqual({ ok: true, dropped: 1 });
    const after = await f.journal.readContextBlocks(identity);
    expect(after.find((b) => b.kind === "summary")?.dropped).toBe(true);
    expect(turn(after, "prior")).toMatchObject({ dropped: true, droppable: false });
    const cut = await f.next("later");
    expect(cut.checkpoint).toBeUndefined();
    // The turn the summary replaced stays out; the retained one stays in.
    expect(cut.records.map((record) => record.recordId)).toEqual(["user-current", "user-later"]);
    expect(await f.journal.dropContext(identity, SUMMARY_TURN)).toMatchObject({ ok: false });
  } finally {
    await f.journal.close();
    rmSync(f.root, { recursive: true, force: true });
  }
});
