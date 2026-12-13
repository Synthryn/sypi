import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextView } from "../../../../../apps/sypi/src/runtime/control.ts";
import { mount, ready, SESSION } from "./harness.tsx";

const MINUTE = 60_000;

afterEach(() => vi.useRealTimers());

/** The readback of a request the profile's own threshold has been reached by (or not): the fixture uses 1000 tokens. */
const over = (trigger: ContextView["trigger"] = "warning"): ContextView => ({
  ...ready("req-1", 0.8),
  trigger,
});

/** Closes on the real clock: unmounting may wait on the renderer's own timers, which a frozen fake clock never runs. */
async function release(t: Awaited<ReturnType<typeof mount>>): Promise<void> {
  vi.useRealTimers();
  await t.close();
}

/** Reports a readback, then lets the idle clock run `minutes` with only microtasks in between. */
async function idle(
  t: Awaited<ReturnType<typeof mount>>,
  minutes: number,
  view: ContextView = over(),
): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.control.report(view);
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
}

describe("idle compaction", () => {
  it("stages the usual compaction once the conversation sat idle at the profile's threshold", async () => {
    const t = await mount({ context: { idleCompactMinutes: 5 } });
    try {
      await idle(t, 4);
      expect(t.control.compactions).toEqual([]);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await release(t);
    }
  });

  it("stages the local shake instead when the idle method is shake", async () => {
    const t = await mount({ context: { idleCompactMinutes: 5, idleCompactMethod: "shake" } });
    try {
      await idle(t, 5);
      expect(t.control.compactions).toEqual([{ method: "shake" }]);
    } finally {
      await release(t);
    }
  });

  it("does nothing below the profile's threshold", async () => {
    const t = await mount({ context: { idleCompactMinutes: 5 } });
    try {
      await idle(t, 10, over("none"));
      expect(t.control.compactions).toEqual([]);
    } finally {
      await release(t);
    }
  });

  it("never compacts with the minutes at 0", async () => {
    const t = await mount({ context: { idleCompactMinutes: 0 } });
    try {
      await idle(t, 600);
      expect(t.control.compactions).toEqual([]);
    } finally {
      await release(t);
    }
  });

  it("honours a token threshold instead of the profile's", async () => {
    // The fixture reports 1000 tokens of input.
    const below = await mount({ context: { idleCompactMinutes: 5, idleCompactTokens: 2000 } });
    try {
      await idle(below, 10, over("warning"));
      expect(below.control.compactions).toEqual([]);
    } finally {
      await release(below);
    }
    const at = await mount({ context: { idleCompactMinutes: 5, idleCompactTokens: 1000 } });
    try {
      await idle(at, 5, over("none"));
      expect(at.control.compactions).toEqual([{}]);
    } finally {
      await release(at);
    }
  });

  it("honours a token threshold while the model's window is unknown", async () => {
    // No ratio: the window is unknown, but the 1000 tokens of input still reach the threshold.
    const t = await mount({ context: { idleCompactMinutes: 5, idleCompactTokens: 1000 } });
    try {
      await idle(t, 5, { ...over("none"), ratio: null });
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await release(t);
    }
  });

  it("never compacts while a run is active", async () => {
    const t = await mount({ context: { idleCompactMinutes: 5 } });
    try {
      await t.push({ type: "run.started", runId: "r1" });
      await idle(t, 16);
      expect(t.control.compactions).toEqual([]);
    } finally {
      await release(t);
    }
  });

  it("never compacts while an approval waits, and does once it is answered", async () => {
    const t = await mount({ context: { idleCompactMinutes: 5 } });
    try {
      await t.push({ type: "approval.requested", approvalId: "a1", prompt: "Run it?" });
      await idle(t, 16);
      expect(t.control.compactions).toEqual([]);
      await t.push({ type: "approval.resolved", approvalId: "a1", approved: true });
      await vi.advanceTimersByTimeAsync(5 * MINUTE);
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await release(t);
    }
  });

  it("treats typing in the composer as activity that postpones compaction", async () => {
    const t = await mount({ context: { idleCompactMinutes: 5 } });
    try {
      await idle(t, 4);
      t.client.setDraft(SESSION, "half a thought");
      t.client.flush();
      await vi.advanceTimersByTimeAsync(4 * MINUTE);
      expect(t.control.compactions).toEqual([]);
      await vi.advanceTimersByTimeAsync(MINUTE);
      expect(t.control.compactions).toEqual([{}]);
    } finally {
      await release(t);
    }
  });
});
