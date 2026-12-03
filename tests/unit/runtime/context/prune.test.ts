import { expect, it, vi } from "vitest";
import {
  choose,
  observe,
  plan,
  prunedRecords,
  standIn,
} from "../../../../packages/runtime/src/context/prune.ts";
import { createContextControl } from "../../../../packages/runtime/src/service/context-control.ts";
import type { OpenJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import type { ConversationRecord } from "../../../../packages/runtime/src/storage/conversation.ts";

vi.mock("../../../../packages/runtime/src/artifacts/originals.ts", () => ({
  createOriginalStore: () => ({
    lifetime: async () => ({ createdAt: Date.now(), pinned: false, expired: false }),
  }),
}));

let sequence = 0;
const base = {
  identity: { sessionId: "s" },
  clientId: "c",
  submissionId: "sub",
  profileId: "p",
} as unknown as Pick<ConversationRecord, "identity" | "clientId" | "submissionId" | "profileId">;
const user = (): ConversationRecord => ({
  ...base,
  recordId: `u${sequence}`,
  kind: "user-message",
  content: { text: "go" },
  sequence: String(++sequence),
});
const result = (effectId: string, stdout = "x".repeat(2000)): ConversationRecord => ({
  ...base,
  recordId: `tool-result:${effectId}`,
  kind: "tool-result",
  effectId,
  content: { status: "completed", operation: "command", exitCode: 1, stdout },
  sequence: String(++sequence),
});
// Turn 1: a, b. Turn 2: c. Turn 3 (current): d.
const history = () => [user(), result("a"), result("b"), user(), result("c"), user(), result("d")];
const all = new Set(["a", "b", "c", "d"]);

it("ages results by the user messages after them", () => {
  expect(observe(history()).map((r) => [r.effectId, r.age])).toEqual([
    ["a", 2],
    ["b", 2],
    ["c", 1],
    ["d", 0],
  ]);
});

it("each mode picks only its own results and leaves the rest", () => {
  const seen = observe(history());
  const ids = (r: Parameters<typeof choose>[1]) => choose(seen, r).map((x) => x.effectId);
  expect(ids({ mode: "keep-last", count: 1 })).toEqual(["a", "b", "c"]);
  expect(ids({ mode: "keep-last", count: 4 })).toEqual([]);
  expect(ids({ mode: "older-than", turns: 2 })).toEqual(["a", "b"]);
  expect(ids({ mode: "ids", effectIds: ["c"] })).toEqual(["c"]);
});

it("a stand-in keeps the outcome and the way back to the original, and the record stays unchanged", () => {
  const record = result("a");
  const before = JSON.stringify(record);
  const stub = standIn(record, 500);
  expect(JSON.stringify(record)).toBe(before);
  expect(stub.content).toMatchObject({
    status: "completed",
    exitCode: 1,
    projection: {
      pruned: true,
      reference: { submissionId: "sub", effectId: "a" },
      originalBytes: 500,
    },
  });
  expect(JSON.stringify(stub.content)).not.toContain("xxxx");
});

it("a result smaller than its stand-in is left alone", () => {
  const seen = observe([user(), result("tiny", "ok"), user()]);
  expect(choose(seen, { mode: "older-than", turns: 1 })).toEqual([]);
  expect(plan(seen, { mode: "ids", effectIds: ["tiny"] }, new Set(["tiny"]), true).skipped).toEqual(
    [{ effectId: "tiny", reason: "too-small" }],
  );
});

it("a plan reports savings, and skips results it cannot take back", () => {
  const seen = observe(history());
  const report = plan(seen, { mode: "ids", effectIds: ["a", "b", "zzz"] }, new Set(["a"]), true);
  expect(report.dropped.map((d) => d.effectId)).toEqual(["a"]);
  expect(report.skipped).toEqual([
    { effectId: "b", reason: "original-unavailable" },
    { effectId: "zzz", reason: "unknown" },
  ]);
  expect(report.tokensSaved).toBeGreaterThan(0);
  expect(report.bytesAfter).toBeLessThan(report.bytesBefore);
});

const bound = (dropped: string[], readable: string[]) => {
  const journal = {} as never;
  return import("../../../../packages/runtime/src/context/prune.ts").then(({ bindPruneHost }) => {
    bindPruneHost(journal, {
      dropped: () => new Set(dropped),
      observe: () => undefined,
      restorable: async () => new Set(readable),
    });
    return journal;
  });
};

it("a request swaps dropped results only, and auto-prune spares the current turn and unreadable originals", async () => {
  const records = history();
  const manual = await prunedRecords(await bound(["a"], []), "s", records, { on: false, keep: 1 });
  expect(manual.records[1]?.content).toMatchObject({ projection: { pruned: true } });
  expect(manual.records[2]).toBe(records[2]);
  expect([...manual.changed]).toEqual([records[1]?.sequence]);

  const auto = await prunedRecords(await bound([], ["a", "b", "c", "d"]), "s", records, {
    on: true,
    keep: 1,
  });
  expect(auto.records.map((r) => r === records[auto.records.indexOf(r)])).toEqual([
    true,
    false,
    false,
    true,
    false,
    true,
    true,
  ]);
  const blocked = await prunedRecords(await bound([], ["a"]), "s", records, { on: true, keep: 1 });
  expect(blocked.changed.size).toBe(1);
  const off = await prunedRecords(await bound([], all as unknown as string[]), "s", records, {
    on: false,
    keep: 1,
  });
  expect(off.records).toBe(records);
});

it("a dry-run restore reports what it would send again and leaves the drops in place", async () => {
  const journal = {
    readSubmission: async () => ({ scope: base, effects: [{ effectId: "a" }, { effectId: "b" }] }),
  } as unknown as OpenJournal;
  const control = createContextControl({
    journal,
    providers: [],
    publish: () => {},
    originalsDirectory: "/unused",
    retentionDays: () => 7,
  });
  await prunedRecords(journal, "s", history(), { on: false, keep: 0 });
  const dropped = await control.prune("s", { mode: "ids", effectIds: ["a", "b"] }, false);
  expect("dropped" in dropped && dropped.dropped.map((d) => d.effectId)).toEqual(["a", "b"]);

  const preview = await control.prune("s", { mode: "restore", effectIds: ["a"] }, true);
  expect(preview).toEqual({ mode: "restore", restored: ["a"] });
  // Still dropped: the dry run changed nothing, so a real restore finds both.
  const real = await control.prune("s", { mode: "restore" }, false);
  expect(real).toEqual({ mode: "restore", restored: ["a", "b"] });
  // Control: once restored, nothing is left to restore.
  expect(await control.prune("s", { mode: "restore" }, true)).toEqual({
    mode: "restore",
    restored: [],
  });
});
