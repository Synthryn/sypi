import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  compactedOnce,
  customPrompt,
  HANDOFF,
  journaledCompaction,
  older,
  setup,
} from "../../../helpers/openai-native-compaction-fixture.ts";

it("nativeCompaction on sends one compact request and replays the encrypted item verbatim", async () => {
  const f = await setup({ compact: "item" });
  try {
    const submit = await compactedOnce(f, { nativeCompaction: "on" });
    expect(f.compactCalls()).toHaveLength(1);
    const call = f.compactCalls()[0]?.body as ControlObject;
    expect(call).toMatchObject({ model: "selected-model" });
    expect(call["tools"]).toBeUndefined();
    expect(call["stream"]).toBeUndefined();
    expect(JSON.stringify(call["input"])).toContain("Older factual conversation 0.");
    // No ordinary summary request follows a successful native one.
    expect(f.summaries()).toHaveLength(0);
    const input = f.requests.at(-1)?.body["input"] as ControlObject[];
    expect(input[0]).toEqual({
      type: "compaction",
      id: "cmp_1",
      encrypted_content: f.blobs[0],
    });
    expect(f.last()).toContain("Newest stays verbatim.");
    // The next turn still carries the item, and compacting again is not needed.
    await submit("A third message.");
    expect(f.last()).toContain(f.blobs[0] as string);
  } finally {
    await f.finish();
  }
});

it.each(["refuse", "malformed"] as const)(
  "a %s compact reply falls back to the ordinary summary",
  async (compact) => {
    const f = await setup({ compact });
    try {
      await compactedOnce(f, { nativeCompaction: "on" });
      expect(f.compactCalls()).toHaveLength(1);
      expect(f.summaries()).toHaveLength(1);
      expect(f.last()).toContain(HANDOFF);
      expect(f.last()).not.toContain("compaction");
    } finally {
      await f.finish();
    }
  },
);

it("nativeCompaction is off by default: no compact request", async () => {
  const f = await setup({ compact: "item" });
  try {
    await compactedOnce(f, {});
    expect(f.compactCalls()).toHaveLength(0);
    expect(f.summaries()).toHaveLength(1);
    expect(f.last()).toContain(HANDOFF);
  } finally {
    await f.finish();
  }
});

it("a fallback after a native compaction still carries the history that compaction covered", async () => {
  const f = await setup({ compact: "item", blobSize: 1_000 });
  try {
    const submit = await f.start("account-a", { nativeCompaction: "on" });
    expect(await submit("Establish previous conversation.")).toMatchObject({ status: "completed" });
    expect(await submit("Newest stays verbatim.")).toMatchObject({ status: "completed" });
    expect(f.compactCalls().length).toBeGreaterThan(0);
    // The provider now refuses, so the next compaction falls back to the ordinary summary.
    f.mode.compact = "refuse";
    const nativeItems = f.blobs.length;
    for (let i = 0; i < 6 && f.summaries().length === 0; i++)
      expect(await submit(older.slice(0, 4_000))).toMatchObject({ status: "completed" });
    expect(f.summaries()).toHaveLength(1);
    expect(f.blobs).toHaveLength(nativeItems);
    // The provider item of the earlier span still goes ahead of the new summary.
    const input = f.requests.at(-1)?.body["input"] as ControlObject[];
    expect(input[0]).toMatchObject({ type: "compaction", encrypted_content: f.blobs.at(-1) });
    expect(f.last()).toContain(HANDOFF);
  } finally {
    await f.finish();
  }
});

it("carried provider items that do not fit the window give way to a local summary of their span", async () => {
  // The first compaction leaves a 63 KB provider item (about 21k tokens), more than the 28k-token window
  // of the last run leaves room for, while the history it replaced and the next span summarise within it.
  const f = await setup({
    compact: "item",
    blobSize: 63_000,
    reply: Array.from({ length: 2000 }, (_, i) => `Older factual conversation ${i}. `).join(""),
  });
  try {
    const first = await f.start("account-a", { nativeCompaction: "on" }, 40_000);
    expect(await first(`Establish previous conversation. `)).toMatchObject({ status: "completed" });
    expect(await first("Newest stays verbatim.")).toMatchObject({ status: "completed" });
    expect(f.compactCalls()).toHaveLength(1);
    const mid = await f.start("account-a", { nativeCompaction: "on" }, 40_000);
    for (let i = 0; i < 2; i++)
      expect(await mid(older.slice(0, 4_000))).toMatchObject({ status: "completed" });
    f.mode.compact = "refuse";
    const second = await f.start("account-a", { nativeCompaction: "on" }, 28_000);
    const summariesBefore = f.summaries().length;
    // The carried item cannot fit this window, so the run summarises locally from the checkpoint before it.
    expect(await second(older.slice(0, 4_000), true)).toMatchObject({ status: "completed" });
    // The first plan (carrying the item) summarised and was refused; the retry summarised the span again.
    const attempts = f.summaries().slice(summariesBefore);
    expect(attempts).toHaveLength(2);
    expect(JSON.stringify(attempts[0]?.body)).not.toContain("Establish previous conversation.");
    // The retry covers more than the person was asked about, so it asks again.
    expect(f.asked).toHaveLength(2);
    // The span the item covered is summarised again, and its first message still reaches the next request.
    expect(JSON.stringify(f.summaries().at(-1)?.body)).toContain(
      "Establish previous conversation.",
    );
    expect(f.last()).toContain("Establish previous conversation.");
    expect(f.blobs.length).toBeGreaterThan(0);
    for (const blob of f.blobs) expect(f.last()).not.toContain(blob);
  } finally {
    await f.finish();
  }
});

const bigReply = Array.from({ length: 2000 }, (_, i) => `Older factual conversation ${i}. `).join(
  "",
);
/** Account A compacts a long history natively; the runtime then reopens bound to `accountId`. */
async function compactedByA(f: Awaited<ReturnType<typeof setup>>) {
  const first = await f.start("account-a", { nativeCompaction: "on" }, 40_000);
  expect(await first("Establish previous conversation.")).toMatchObject({ status: "completed" });
  expect(await first("Newest stays verbatim.")).toMatchObject({ status: "completed" });
  expect(f.compactCalls()).toHaveLength(1);
}

it("a changed account binding does not replay the item and compacts again before sending", async () => {
  const f = await setup({ compact: "item", blobSize: 4_000, reply: bigReply });
  try {
    await compactedByA(f);
    const before = f.requests.length;
    const second = await f.start("account-b", { nativeCompaction: "on" }, 24_000);
    expect(await second("Third message.", true)).toMatchObject({ status: "completed" });
    const after = f.requests.slice(before);
    // Account A's item is in nothing account B sends, including its own compact request.
    expect(after.map((r) => JSON.stringify(r.body)).join("")).not.toContain(f.blobs[0] as string);
    expect(f.compactCalls()).toHaveLength(2);
    expect(f.last()).toContain(f.blobs[1] as string);
  } finally {
    await f.finish();
  }
});

it("a changed model alone does not replay the item either", async () => {
  const f = await setup({ compact: "item", blobSize: 4_000, reply: bigReply });
  try {
    await compactedByA(f);
    const before = f.requests.length;
    const second = await f.start("account-a", { nativeCompaction: "on" }, 24_000, "other-model");
    expect(await second("Third message.", true)).toMatchObject({ status: "completed" });
    const after = f.requests.slice(before);
    expect(after.map((r) => JSON.stringify(r.body)).join("")).not.toContain(f.blobs[0] as string);
    expect(f.compactCalls()).toHaveLength(2);
    expect(f.last()).toContain(f.blobs[1] as string);
  } finally {
    await f.finish();
  }
});

it("a mismatched binding with a long history is summarised locally before the request is sent", async () => {
  const f = await setup({ compact: "item", blobSize: 4_000, reply: bigReply });
  try {
    await compactedByA(f);
    const before = f.requests.length;
    // Without the item the whole history (about 26k tokens) no longer fits this 28k-token window.
    const second = await f.start("account-b", {}, 24_000);
    expect(await second("Third message.", true)).toMatchObject({ status: "completed" });
    const after = f.requests.slice(before);
    expect(f.compactCalls()).toHaveLength(1);
    expect(after).toHaveLength(2);
    expect(JSON.stringify(after[0]?.body)).toContain(customPrompt);
    expect(f.last()).toContain(HANDOFF);
    expect(f.last()).not.toContain("ENCRYPTED");
    expect(JSON.stringify(f.requests.at(-1)?.body).length).toBeLessThan(24_000 * 3);
  } finally {
    await f.finish();
  }
});

it("a compact request body that does not fit the window is never sent: the local summary compacts instead", async () => {
  // The carried item (about 9k tokens) plus the span to compact exceeds 20k, though the span alone, and the
  // item with its summary, fit.
  const f = await setup({
    compact: "item",
    blobSize: 27_000,
    reply: bigReply,
    later: bigReply.slice(0, 32_000),
  });
  try {
    const first = await f.start("account-a", { nativeCompaction: "on" }, 60_000);
    expect(await first("Establish previous conversation.")).toMatchObject({ status: "completed" });
    expect(await first("Kept after the first compaction.")).toMatchObject({ status: "completed" });
    for (let i = 0; i < 2; i++)
      expect(await first(older.slice(0, 4_000))).toMatchObject({ status: "completed" });
    const carried = f.blobs.at(-1) as string;
    const calls = f.compactCalls().length;
    const before = journaledCompaction(f.root);
    const second = await f.start("account-a", { nativeCompaction: "on" }, 20_000);
    expect(await second("Newest stays verbatim.", true)).toMatchObject({ status: "completed" });
    // 1. The compact endpoint is not reached. 2. Nothing native is journaled. 3. The ordinary summary took over.
    expect(f.compactCalls()).toHaveLength(calls);
    const after = journaledCompaction(f.root);
    expect(after.nativeEffects).toBe(before.nativeEffects);
    expect(after.checkpoints).toHaveLength(before.checkpoints.length + 1);
    const checkpoint = after.checkpoints.at(-1) as ControlObject;
    expect(checkpoint["summaryEffectId"]).toMatch(/^context-summary:[^:]+$/);
    expect(checkpoint["text"]).toContain(HANDOFF);
    expect(f.summaries()).toHaveLength(1);
    // The provider item of the earlier span and the newest prompt both still reach the next request.
    expect(f.last()).toContain(HANDOFF);
    expect(f.last()).toContain(carried);
    expect(f.last()).toContain("Newest stays verbatim.");
  } finally {
    await f.finish();
  }
});
