import { afterEach, describe, expect, it } from "vitest";
import { limitsFromHeaders } from "../../../../packages/runtime/src/providers/_shared/header-limits.ts";
import {
  setSubscriptionAutoWait,
  SubscriptionPause,
} from "../../../../packages/runtime/src/service/subscription-pause.ts";
import { fakeClock, isSettled, START } from "./subscription-pause-fixtures.ts";

/** One 429 observed the way the account transport does it. */
function rateLimited(pause: SubscriptionPause, headers: Record<string, string>, now: number) {
  const limits = limitsFromHeaders({
    provider: "kimi-code",
    accountId: "acct",
    headers: new Headers(headers),
    status: 429,
    now,
    billing: "API billing",
    unstatedWaitMs: () => pause.unstatedWaitMs("kimi-code", "acct"),
  });
  if (!limits) throw new Error("the 429 produced no limits");
  pause.observe(limits);
}

describe("with the automatic wait off", () => {
  afterEach(() => setSubscriptionAutoWait(true));

  it("neither pauses on a rate limit nor takes a schedule step, so the request fails as it is", () => {
    const pause = new SubscriptionPause({ clock: fakeClock(START), jitterMs: 0 });
    setSubscriptionAutoWait(false);
    expect(pause.unstatedWaitMs("kimi-code", "acct")).toBeUndefined();
    rateLimited(pause, { "retry-after": "45" }, START);
    expect(pause.pauses()).toEqual([]);
    setSubscriptionAutoWait(true);
    rateLimited(pause, { "retry-after": "45" }, START);
    expect(pause.pauses()).toHaveLength(1);
  });
});

describe("a rate limit without a stated reset", () => {
  it("resumes at Retry-After, ignoring the schedule", async () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, jitterMs: 0, unstatedBackoffSeconds: [999] });
    rateLimited(pause, { "retry-after": "45" }, START);
    const gate = pause.gate("kimi-code", "acct");
    clock.advance(44_000);
    expect(await isSettled(gate)).toBe(false);
    clock.advance(1_000);
    expect(await isSettled(gate)).toBe(true);
  });

  it("takes the schedule step when nothing at all is stated, and escalates on a repeat", async () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, jitterMs: 0, unstatedBackoffSeconds: [30, 120] });
    rateLimited(pause, {}, START);
    let gate = pause.gate("kimi-code", "acct");
    clock.advance(29_000);
    expect(await isSettled(gate)).toBe(false);
    clock.advance(1_000);
    expect(await isSettled(gate)).toBe(true);

    rateLimited(pause, {}, START + 30_000);
    gate = pause.gate("kimi-code", "acct");
    clock.advance(119_000);
    expect(await isSettled(gate)).toBe(false);
    clock.advance(1_000);
    expect(await isSettled(gate)).toBe(true);

    // The last step repeats rather than growing without bound.
    rateLimited(pause, {}, START + 150_000);
    expect(pause.pauses()[0]?.resetsAt).toBe(new Date(START + 150_000 + 120_000).toISOString());
  });

  it("starts the schedule over after a request gets through", () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, jitterMs: 0, unstatedBackoffSeconds: [30, 120] });
    expect(pause.unstatedWaitMs("kimi-code", "acct")).toBe(30_000);
    expect(pause.unstatedWaitMs("kimi-code", "acct")).toBe(120_000);
    pause.succeeded("kimi-code", "acct");
    expect(pause.unstatedWaitMs("kimi-code", "acct")).toBe(30_000);
    expect(pause.unstatedWaitMs("kimi-code", "other")).toBe(30_000);
  });

  it("never pauses on a guess when the schedule is empty", () => {
    const clock = fakeClock(START);
    const pause = new SubscriptionPause({ clock, unstatedBackoffSeconds: [] });
    const limits = limitsFromHeaders({
      provider: "kimi-code",
      accountId: "acct",
      headers: new Headers(),
      status: 429,
      now: START,
      unstatedWaitMs: () => pause.unstatedWaitMs("kimi-code", "acct"),
    });
    expect(limits).toBeUndefined();
    expect(pause.pauses()).toEqual([]);
  });

  it("refuses a schedule that is too long or holds a step out of range", () => {
    const pause = new SubscriptionPause();
    expect(() => pause.setUnstatedBackoff([0])).toThrow(RangeError);
    expect(() => pause.setUnstatedBackoff([1.5])).toThrow(RangeError);
    expect(() => pause.setUnstatedBackoff(Array.from({ length: 17 }, () => 1))).toThrow(RangeError);
    expect(() => pause.setUnstatedBackoff([86_401])).toThrow(RangeError);
  });
});
