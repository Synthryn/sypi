import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, ready, SESSION } from "./harness.tsx";

const MINUTE = 60_000;

afterEach(() => vi.useRealTimers());

/** Reports a readback, then lets the idle clock run `minutes` with only microtasks in between. */
async function idle(t: Awaited<ReturnType<typeof mount>>, minutes: number): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.control.report(ready("req-1", 0.8));
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
}

describe("idle compaction", () => {
  it("stages the usual compaction once the conversation sat idle above the threshold", async () => {
    const t = await mount({
      context: { idleCompactMinutes: 5 },
      session: { compactThreshold: 70 },
    });
    try {
      await idle(t, 4);
      expect(t.control.compactions).toEqual([]);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await t.close();
    }
  });

  it("does nothing below the threshold or with the setting off", async () => {
    const low = await mount({
      context: { idleCompactMinutes: 5 },
      session: { compactThreshold: 90 },
    });
    try {
      await idle(low, 10);
      expect(low.control.compactions).toEqual([]);
    } finally {
      await low.close();
    }
    vi.useRealTimers();
    const off = await mount({
      context: { idleCompactMinutes: 0 },
      session: { compactThreshold: 70 },
    });
    try {
      await idle(off, 600);
      expect(off.control.compactions).toEqual([]);
    } finally {
      await off.close();
    }
  });

  it("never compacts while a run is active", async () => {
    const t = await mount({
      context: { idleCompactMinutes: 5 },
      session: { compactThreshold: 70 },
    });
    try {
      await t.push({ type: "run.started", runId: "r1" });
      await idle(t, 16);
      expect(t.control.compactions).toEqual([]);
    } finally {
      await t.close();
    }
  });

  it("never compacts while an approval waits, and does once it is answered", async () => {
    const t = await mount({
      context: { idleCompactMinutes: 5 },
      session: { compactThreshold: 70 },
    });
    try {
      await t.push({ type: "approval.requested", approvalId: "a1", prompt: "Run it?" });
      await idle(t, 16);
      expect(t.control.compactions).toEqual([]);
      await t.push({ type: "approval.resolved", approvalId: "a1", approved: true });
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await t.close();
    }
  });

  it("treats typing in the composer as activity that postpones compaction", async () => {
    const t = await mount({
      context: { idleCompactMinutes: 5 },
      session: { compactThreshold: 70 },
    });
    try {
      await idle(t, 4);
      t.client.setDraft(SESSION, "half a thought");
      t.client.flush();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(t.control.compactions).toEqual([]);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await t.close();
    }
  });
});
