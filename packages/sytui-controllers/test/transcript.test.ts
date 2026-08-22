import { describe, expect, it } from "vitest";

import { TranscriptController, type TranscriptEntry } from "../src/index.ts";

function entry(id: string | number, content = `message ${String(id)}`): TranscriptEntry {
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

  it("does not expose rows after disposal", () => {
    const controller = new TranscriptController();
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(controller.append(entry("late"))).toMatchObject({
      ok: false,
      error: { code: "controller-disposed" },
    });
  });
});
