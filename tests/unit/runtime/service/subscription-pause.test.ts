import { describe, expect, it } from "vitest";
import type { ProviderLimits } from "../../../../packages/protocol/src/provider-limits.ts";
import { parseSubscriptionPauses } from "../../../../packages/protocol/src/subscription-pause.ts";
import {
  SubscriptionPause,
  SubscriptionPauseCancelled,
  type PauseClock,
} from "../../../../packages/runtime/src/service/subscription-pause.ts";

/** A clock that only moves when the test says so. */
function fakeClock(start: number): PauseClock & { advance(milliseconds: number): void } {
  let now = start;
  let nextId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run, milliseconds) => {
      const id = ++nextId;
      timers.set(id, { at: now + milliseconds, run });
      return id;
    },
    clearTimeout: (timer) => void timers.delete(timer as number),
    advance(milliseconds) {
      now += milliseconds;
      for (const [id, timer] of [...timers].toSorted((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
  };
}

const START = Date.parse("2026-11-22T12:00:00Z");
const iso = (offsetMs: number) => new Date(START + offsetMs).toISOString();

function limits(blockedUntil: number | null, accountId = "acct"): ProviderLimits {
  const exhausted = blockedUntil !== null;
  return {
    provider: "anthropic",
    accountId,
    billing: "subscription",
    plan: "max",
    observedAt: iso(0),
    source: "response-headers",
    windows: [
      {
        id: "5h",
        label: "5 hours",
        usedPercent: exhausted ? 100 : 20,
        resetsAt: exhausted ? iso(blockedUntil) : iso(3_600_000),
        windowMinutes: 300,
        status: exhausted ? "exhausted" : "ok",
      },
    ],
    blockedUntil: blockedUntil === null ? null : iso(blockedUntil),
    spend: null,
  };
}

/** Reports whether `promise` has settled yet, after letting queued microtasks run. */
async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  promise
    .then(
      () => (done = true),
      () => (done = true),
    )
    .catch(() => undefined);
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  return done;
}

describe("SubscriptionPause", () => {
  it("holds requests for an exhausted account and releases them at reset plus jitter", async () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, jitterMs: 10_000, random: () => 0.5 });
    const seen: number[] = [];
    pause.onChange((event) => seen.push(event.pauses.length));
    pause.observe(limits(600_000));

    const [view] = pause.pauses();
    expect(view).toMatchObject({ window: "5h", resetsAt: iso(600_000), resumeAt: iso(605_000) });

    const other = pause.gate("anthropic", "someone-else");
    const held = pause.gate("anthropic", "acct");
    expect(await isSettled(other)).toBe(true);
    expect(await isSettled(held)).toBe(false);

    clock.advance(604_999);
    expect(await isSettled(held)).toBe(false);
    clock.advance(1);
    await expect(held).resolves.toBeUndefined();
    expect(pause.pauses()).toEqual([]);
    expect(seen).toEqual([1, 0]);
    await expect(pause.gate("anthropic", "acct")).resolves.toBeUndefined();
  });

  it("does not pause without a stated reset, and a later clear record ends the pause", async () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, jitterMs: 0 });
    pause.observe({
      ...limits(null),
      windows: [
        {
          id: "5h",
          label: "5 hours",
          usedPercent: 100,
          resetsAt: null,
          windowMinutes: 300,
          status: "exhausted",
        },
      ],
    });
    expect(pause.pauses()).toEqual([]);

    pause.observe(limits(600_000));
    const held = pause.gate("anthropic", "acct");
    pause.observe(limits(null));
    await expect(held).resolves.toBeUndefined();
    expect(pause.pauses()).toEqual([]);
  });

  it("keeps waiting requests when the provider moves the reset time", async () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, jitterMs: 0 });
    pause.observe(limits(60_000));
    const held = pause.gate("anthropic", "acct");
    pause.observe(limits(120_000));
    expect(pause.pauses()[0]).toMatchObject({ pausedAt: iso(0), resumeAt: iso(120_000) });
    clock.advance(60_000);
    expect(await isSettled(held)).toBe(false);
    clock.advance(60_000);
    await expect(held).resolves.toBeUndefined();
  });

  it("resumes on request, and cancel fails the waiting request instead of sending it", async () => {
    const pause = new SubscriptionPause({ clock: fakeClock(START), jitterMs: 0 });
    pause.observe(limits(600_000));
    const key = SubscriptionPause.keyOf("anthropic", "acct");
    const manual = pause.gate("anthropic", "acct");
    expect(pause.resume(key)).toBe(true);
    await expect(manual).resolves.toBeUndefined();
    expect(pause.resume(key)).toBe(false);

    pause.observe(limits(600_000));
    const cancelled = pause.gate("anthropic", "acct");
    expect(pause.cancel(key)).toBe(true);
    await expect(cancelled).rejects.toBeInstanceOf(SubscriptionPauseCancelled);
  });

  it("lets an aborted request leave the queue without ending the pause", async () => {
    const pause = new SubscriptionPause({ clock: fakeClock(START), jitterMs: 0 });
    pause.observe(limits(600_000));
    const controller = new AbortController();
    const held = pause.gate("anthropic", "acct", controller.signal);
    controller.abort(new Error("stopped"));
    await expect(held).rejects.toThrow("stopped");
    expect(pause.pauses()).toHaveLength(1);
  });

  it("publishes views the client validates", () => {
    const pause = new SubscriptionPause({ clock: fakeClock(START), jitterMs: 0 });
    pause.observe(limits(600_000));
    expect(parseSubscriptionPauses(pause.pauses())).toEqual(pause.pauses());
    expect(parseSubscriptionPauses([{ ...pause.pauses()[0], resumeAt: "soon" }])).toBeUndefined();
  });
});
