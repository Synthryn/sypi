import { expect, it, vi } from "vitest";
import {
  choose,
  observe,
  plan,
  prunedRecords,
  shakeSelection,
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
      drop: () => undefined,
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

// Responses-shaped tool calls: the assistant record carries the call arguments as a JSON string.
const ask = (calls: { id: string; name: string; args: object }[]): ConversationRecord => ({
  ...base,
  recordId: `a${sequence}`,
  kind: "assistant-message",
  content: { text: "" },
  provider: {
    providerId: "responses",
    accountBindingId: "acct",
    opaque: calls.map(({ id, name, args }) => ({
      type: "function_call",
      call_id: id,
      name,
      arguments: JSON.stringify(args),
    })),
  },
  sequence: String(++sequence),
});
const tool = (effectId: string, content: ConversationRecord["content"]): ConversationRecord => ({
  ...base,
  recordId: `tool-result:${effectId}`,
  kind: "tool-result",
  effectId,
  content,
  sequence: String(++sequence),
});
const whole = (text = "y".repeat(3000)) => ({
  status: "completed",
  operation: "read",
  text,
  revision: "r".repeat(64),
});
const ranged = {
  status: "completed",
  operation: "read-range",
  offset: 0,
  requestedBytes: 3000,
  bytesRead: 3000,
  eof: false,
  encoding: "utf-8",
  text: "z".repeat(3000),
};
const quiet = {
  status: "completed",
  operation: "command",
  exitCode: 0,
  signal: null,
  stdout: "",
  stderr: "",
  stdoutRedacted: false,
  stderrRedacted: false,
  stdoutTransformed: false,
  stderrTransformed: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  cleanup: { status: "complete", descendants: 0, method: "process-group" },
  decision: {
    source: "policy",
    rule: "allow-listed",
    reviewer: { provider: "p", model: "m", decision: "allow" },
  },
};
// No prune host: stale projections need no stored originals.
const unbound = async () => ({}) as OpenJournal;
const content = (records: readonly ConversationRecord[], effectId: string) =>
  records.find((record) => record.effectId === effectId)?.content as Record<string, unknown>;
const both = { supersedeReads: true, dropUseless: true };

it("a read is left out once the same file is read again in full, and the newest read stays", async () => {
  const records = [
    user(),
    ask([{ id: "r1", name: "read", args: { path: "src/a.ts" } }]),
    tool("r1", whole()),
    ask([
      { id: "r2", name: "read", args: { path: "src/a.ts", range: { offset: 0, bytes: 3000 } } },
    ]),
    tool("r2", ranged),
    ask([{ id: "r3", name: "read", args: { path: "./src/a.ts" } }]),
    tool("r3", whole("newest")),
    ask([{ id: "r4", name: "read", args: { path: "src/b.ts" } }]),
    tool("r4", whole()),
  ];
  const out = await prunedRecords(await unbound(), "s", records, { on: false, keep: 1 }, both);
  expect(content(out.records, "r1")).toMatchObject({
    projection: { pruned: true, transform: "context-superseded-v1" },
  });
  expect(content(out.records, "r2")).toMatchObject({ projection: { pruned: true } });
  expect(content(out.records, "r3")).toMatchObject({ text: "newest" });
  expect(content(out.records, "r4")).toBe(records[8]?.content);
  expect([...out.changed]).toEqual([records[2]?.sequence, records[4]?.sequence]);
});

it("a later ranged read does not cover an earlier read, and other tools' paths do not count", async () => {
  const records = [
    user(),
    ask([{ id: "r1", name: "read", args: { path: "a.ts" } }]),
    tool("r1", whole()),
    ask([
      { id: "e1", name: "edit", args: { path: "a.ts" } },
      { id: "r2", name: "read", args: { path: "a.ts", range: { offset: 0, bytes: 10 } } },
    ]),
    tool("e1", { status: "completed", operation: "edit", revision: "x".repeat(64) }),
    tool("r2", ranged),
    ask([{ id: "w1", name: "write", args: { path: "a.ts" } }]),
    tool("w1", whole()),
  ];
  const out = await prunedRecords(await unbound(), "s", records, { on: false, keep: 1 }, both);
  expect(out.records).toBe(records);
});

it("an empty result leaves the request once the model answered after it; failures and unanswered results stay", async () => {
  const records = [
    user(),
    ask([
      { id: "c1", name: "command", args: {} },
      { id: "c2", name: "command", args: {} },
      { id: "s1", name: "search", args: { path: "a.ts" } },
    ]),
    tool("c1", quiet),
    tool("c2", { ...quiet, exitCode: 1 }),
    tool("s1", { status: "rejected", reason: "missing" }),
    ask([{ id: "c3", name: "command", args: {} }]),
    tool("c3", quiet),
  ];
  const out = await prunedRecords(await unbound(), "s", records, { on: false, keep: 1 }, both);
  expect(content(out.records, "c1")).toEqual({
    status: "completed",
    operation: "command",
    projection: { pruned: true, text: "[Found nothing.]" },
  });
  expect(content(out.records, "c2")).toBe(records[3]?.content);
  expect(content(out.records, "s1")).toBe(records[4]?.content);
  // Nothing has answered c3 yet: the model has not seen it.
  expect(content(out.records, "c3")).toBe(quiet);
});

it("decisions only grow as the conversation does, and with both settings off the request is unchanged", async () => {
  const first = [
    user(),
    ask([{ id: "r1", name: "read", args: { path: "a.ts" } }]),
    tool("r1", whole()),
    ask([{ id: "r2", name: "read", args: { path: "a.ts" } }]),
    tool("r2", whole()),
  ];
  const later = [
    ...first,
    ask([{ id: "c1", name: "command", args: {} }]),
    tool("c1", quiet),
    ask([]),
  ];
  const before = await prunedRecords(await unbound(), "s", first, { on: false, keep: 1 }, both);
  const after = await prunedRecords(await unbound(), "s", later, { on: false, keep: 1 }, both);
  expect(before.changed.size).toBeGreaterThan(0);
  for (const seq of before.changed) expect(after.changed.has(seq)).toBe(true);
  expect(after.records.slice(0, first.length)).toEqual(before.records);
  const off = await prunedRecords(
    await unbound(),
    "s",
    later,
    { on: false, keep: 1 },
    {
      supersedeReads: false,
      dropUseless: false,
    },
  );
  expect(off.records).toBe(later);
  expect(off.changed.size).toBe(0);
});

it("shake never selects the latest user turn's results or a tool call that has no result yet", async () => {
  const records = [
    user(),
    result("a"),
    ask([{ id: "open", name: "read", args: { path: "x" } }]),
    user(),
    result("b"),
    ask([{ id: "pending", name: "read", args: { path: "y" } }]),
  ];
  const picked = await shakeSelection(await bound([], ["a", "b"]), "s", records, 0);
  expect(picked.effectIds).toEqual(["a"]);
});
