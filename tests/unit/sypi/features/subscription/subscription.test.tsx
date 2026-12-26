import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import type { ControlResult } from "../../../../../apps/sypi/src/runtime/control.ts";
import {
  createSubscriptionSource,
  type SubscriptionCall,
} from "../../../../../apps/sypi/src/runtime/subscription.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { subscriptionFeature } from "../../../../../apps/sypi/src/features/subscription/index.ts";
import { formatCountdown } from "../../../../../apps/sypi/src/features/subscription/model.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const PAUSE: SubscriptionPauseView = {
  key: "anthropic\u0000acct",
  provider: "anthropic",
  accountId: "acct",
  plan: "max",
  window: "5h",
  pausedAt: at(0),
  resetsAt: at(3_900_000),
  resumeAt: at(3_900_000),
};

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const calls: [string, string][] = [];
  let reply: ControlResult = { ok: true };
  const call: SubscriptionCall = (method, params) => {
    calls.push([method, params.key]);
    return Promise.resolve(reply);
  };
  const source = createSubscriptionSource(call);
  const { feature, control } = subscriptionFeature({ source });
  mounted = await mountFeature(feature, ["statusline", "stop"], { settings });
  statusline.install({ ...mounted });
  await mounted.settle();
  return {
    ...mounted,
    source,
    control,
    calls,
    failWith: (reason: string) => (reply = { ok: false, reason }),
    pause: async (...views: SubscriptionPauseView[]) => {
      source.pauses.set(views);
      await mounted?.settle();
    },
    elapse: async (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
      await mounted?.settle();
    },
  };
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.useRealTimers();
});

describe("subscription pause surface", () => {
  it("shows nothing until the runtime pauses an account, then the segment and the banner count down", async () => {
    const t = await mount();
    expect(t.view.frame()).not.toContain("paused");
    expect(t.view.frame()).not.toContain("Resume now");

    await t.pause(PAUSE);
    expect(t.view.frame()).toContain("paused 5h \u00b7 1h 05m");
    expect(t.view.frame()).toContain(
      "anthropic account acct: 5h limit reached. Resuming in 1h 05m.",
    );
    expect(t.view.frame()).toContain("Resume now");

    await t.elapse(5 * 60_000);
    expect(t.view.frame()).toContain("paused 5h \u00b7 1h 00m");

    await t.pause();
    expect(t.view.frame()).not.toContain("paused");
    expect(t.view.frame()).not.toContain("Resume now");
  });

  it("calls a limit that only states a wait a rate limit, with the account's name", async () => {
    const t = await mount();
    await t.pause({ ...PAUSE, provider: "groq", accountId: "work", window: "retry" });
    expect(t.view.frame()).toContain("groq account work: rate limit reached.");
  });

  it("says resuming once the reset time has passed and the runtime has not resumed yet", async () => {
    const t = await mount();
    await t.pause(PAUSE);
    await t.elapse(3_900_000 + 1000);
    expect(t.view.frame()).toContain("resuming\u2026");
    expect(t.view.frame()).not.toContain("1h");
  });

  it("the countdown format, texts and switches are settings applied live", async () => {
    const t = await mount();
    await t.pause(PAUSE);
    t.config.set(
      configWith({
        subscription: {
          countdownFormat: "clock",
          segment: "limit {countdown}",
          resumeLabel: "Go now",
        },
      }),
    );
    await t.settle();
    expect(t.view.frame()).toContain("limit 01:05:00");
    expect(t.view.frame()).toContain("Go now");

    t.config.set(configWith({ subscription: { banner: false } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("Resuming in");
    expect(t.view.frame()).toContain("paused 5h");

    t.config.set(configWith({ subscription: { enabled: false } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("paused");
  });

  it("resume and cancel go to the runtime for the pause that ends first and show a refusal", async () => {
    const t = await mount();
    const later = { ...PAUSE, key: "openai\u0000other", resumeAt: at(7_200_000) };
    await t.pause(later, PAUSE);

    await t.control.resume();
    await t.control.cancel();
    expect(t.calls).toEqual([
      ["client.subscription.resume", PAUSE.key],
      ["client.subscription.cancel", PAUSE.key],
    ]);

    t.failWith("that subscription is no longer paused");
    await t.control.resume();
    await t.settle();
    expect(t.view.frame()).toContain("Not sent: that subscription is no longer paused");
  });

  it("registers actions for resuming and cancelling", async () => {
    const t = await mount();
    await t.pause(PAUSE);
    expect(await t.actions.run("subscription.resume")).toEqual({ ok: true });
    expect(await t.actions.run("subscription.cancel")).toEqual({ ok: true });
    expect(t.calls).toEqual([
      ["client.subscription.resume", PAUSE.key],
      ["client.subscription.cancel", PAUSE.key],
    ]);
  });
});

describe("formatCountdown", () => {
  it("reads in the three formats and never goes negative", () => {
    expect(formatCountdown(3_900_000, "compact")).toBe("1h 05m");
    expect(formatCountdown(245_000, "compact")).toBe("4m 05s");
    expect(formatCountdown(30_000, "compact")).toBe("30s");
    expect(formatCountdown(90_000_000, "compact")).toBe("1d 01h");
    expect(formatCountdown(3_900_000, "clock")).toBe("01:05:00");
    expect(formatCountdown(3_900_000, "long")).toBe("1 hour 5 minutes");
    expect(formatCountdown(3_600_000, "long")).toBe("1 hour");
    expect(formatCountdown(-5000, "compact")).toBe("0s");
  });

  it("names the commands after waiting and still answers to the old names", async () => {
    const t = await mount();
    const names = t.actions.list().flatMap((action) => action.slash ?? []);
    expect(names.filter((name) => name.includes("-"))).toEqual(
      expect.arrayContaining(["resume-waiting", "resume-subscription", "stop-waiting"]),
    );
    expect(names.indexOf("stop-waiting")).toBeLessThan(names.indexOf("cancel-subscription"));
  });
});
