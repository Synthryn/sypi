import { describe, expect, it } from "vitest";

import {
  MAX_TRANSCRIPT_BYTES,
  TranscriptController,
  type TranscriptEntry,
  type TranscriptKey,
} from "../src/index.ts";

function entry(id: TranscriptKey, content = `message ${String(id)}`): TranscriptEntry {
  return { id, content, kind: "plain", role: "assistant" };
}

describe("TranscriptController", () => {
  it("keeps keyed append, update, trim, and follow-tail operations explicit", () => {
    const controller = new TranscriptController({ maxEntries: 3 });

    expect(controller.append(entry("one")).ok).toBe(true);
    expect(controller.append([entry("two"), entry("three")]).ok).toBe(true);
    expect(controller.update("two", { content: "updated" })).toMatchObject({
      ok: true,
      value: { entries: [{ id: "one" }, { id: "two", content: "updated" }, { id: "three" }] },
    });
    expect(controller.append(entry("four"))).toMatchObject({
      ok: true,
      value: { entries: [{ id: "two" }, { id: "three" }, { id: "four" }], trimmed: 1 },
    });
    expect(controller.setFollowTail(false)).toMatchObject({
      ok: true,
      value: { followTail: false },
    });
    expect(controller.dispatch({ kind: "keyboard", key: "End" })).toMatchObject({
      ok: true,
      value: { commandId: "transcript.follow-tail", snapshot: { followTail: true } },
    });
    expect(controller.trim(1)).toMatchObject({
      ok: true,
      value: { entries: [{ id: "four" }], trimmed: 3 },
    });
  });

  it("rejects duplicate keys without mutating the current snapshot", () => {
    const controller = new TranscriptController({ entries: [entry(1)] });
    const before = controller.snapshot;
    expect(controller.append(entry(1))).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot).toBe(before);
  });

  it("keeps ten thousand logical rows while materializing a bounded tail", () => {
    const controller = new TranscriptController({ maxEntries: 10_000 });
    const entries = Array.from({ length: 10_000 }, (_, index) => entry(index));

    expect(controller.append(entries).ok).toBe(true);
    expect(controller.snapshot.entries).toHaveLength(10_000);
    const window = controller.materialize(32);
    expect(window.entries).toHaveLength(32);
    expect(window.start).toBe(9_968);
    expect(window.end).toBe(10_000);
    expect(window.hasEarlier).toBe(true);
    expect(window.hasLater).toBe(false);
  });

  it("keeps non-finite retained-scroll offsets bounded", () => {
    const controller = new TranscriptController({
      entries: Array.from({ length: 10 }, (_, index) => entry(index)),
      followTail: false,
    });

    const window = controller.materialize(4, Number.NaN);

    expect(window).toMatchObject({ start: 0, end: 4, total: 10 });
    expect(window.entries).toHaveLength(4);
  });

  it("treats a positive infinite retained-scroll offset as the newest window", () => {
    const controller = new TranscriptController({
      entries: Array.from({ length: 10 }, (_, index) => entry(index)),
      followTail: false,
    });

    const window = controller.materialize(4, Number.POSITIVE_INFINITY);

    expect(window).toMatchObject({ start: 6, end: 10, total: 10 });
  });

  it("bounds bigint keys before indexing them", () => {
    const oversized = BigInt("1" + "0".repeat(256));

    expect(() => new TranscriptController({ entries: [entry(oversized)] })).toThrow(
      "entry key exceeds the supported limit",
    );
  });

  it("exports the aggregate byte budget used by the default controller", () => {
    expect(new TranscriptController().snapshot.maxBytes).toBe(MAX_TRANSCRIPT_BYTES);
  });

  it("enforces an aggregate byte budget while retaining the newest rows", () => {
    const controller = new TranscriptController({ maxEntries: 10_000, maxBytes: 256 });
    const entries = Array.from({ length: 100 }, (_, index) => entry(index, "x".repeat(24)));

    expect(controller.append(entries).ok).toBe(true);
    expect(controller.snapshot.bytes).toBeLessThanOrEqual(256);
    expect(controller.snapshot.maxBytes).toBe(256);
    expect(controller.snapshot.entries.at(-1)?.id).toBe(99);
    expect(controller.snapshot.trimmed).toBeGreaterThan(0);
  });

  it("keeps a keyed update addressable when its replacement evicts older rows", () => {
    const controller = new TranscriptController({ maxEntries: 3, maxBytes: 80 });
    expect(
      controller.append([entry("one", "one"), entry("two", "two"), entry("three", "three")]).ok,
    ).toBe(true);

    const result = controller.update("one", {
      content: "updated content that consumes the budget",
    });

    expect(result).toMatchObject({ ok: true, value: { entries: [{ id: "one" }] } });
    expect(controller.snapshot.entries[0]?.content).toBe(
      "updated content that consumes the budget",
    );
  });

  it("keeps repeated tail updates bounded across ten thousand rows", () => {
    const controller = new TranscriptController({ maxEntries: 10_000, maxBytes: 1_000_000 });
    expect(controller.append(Array.from({ length: 10_000 }, (_, index) => entry(index))).ok).toBe(
      true,
    );

    for (let revision = 0; revision < 128; revision++) {
      expect(controller.update(9_999, { content: `tail revision ${revision}` }).ok).toBe(true);
    }

    expect(controller.snapshot.entries).toHaveLength(10_000);
    expect(controller.snapshot.entries.at(-1)?.content).toBe("tail revision 127");
    expect(controller.snapshot.bytes).toBeLessThanOrEqual(controller.snapshot.maxBytes);
  });

  it("does not expose rows after disposal", () => {
    const controller = new TranscriptController();
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(controller.append(entry("late"))).toMatchObject({
      ok: false,
      error: { code: "controller-disposed" },
    });
  });
});
