import { describe, expect, it } from "vitest";
import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import {
  followAutoResets,
  pickCredit,
} from "../../../../../apps/sypi/src/features/usage/auto-resets.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { FakeResets } from "./resets.test.tsx";

const NOW = Date.parse("2026-11-22T14:00:00Z");
const hours = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
const PAUSE: SubscriptionPauseView = {
  key: "k1",
  provider: "openai-codex",
  accountId: "me@x.test",
  plan: "plus",
  window: "weekly",
  pausedAt: "2026-11-22T12:00:00Z", // blocked 120 minutes at NOW
  resetsAt: "2026-11-22T20:00:00Z",
  resumeAt: "2026-11-22T20:00:00Z",
};

function setup(
  resets: Record<string, unknown>,
  options: { paused?: boolean; saved?: boolean; fake?: FakeResets } = {},
) {
  let clock = NOW;
  const fake = options.fake ?? new FakeResets();
  const client = createClientStore({ schedule: () => () => undefined });
  client.switchSession("s1");
  client.push({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
  client.flush();
  const pauses = createStore<readonly SubscriptionPauseView[]>(
    options.paused === false ? [] : [PAUSE],
  );
  const config = testConfig({
    usage: { savedResets: options.saved ?? true },
    savedResets: resets,
  });
  const auto = followAutoResets({
    pauses,
    resets: () => fake,
    accounts: () => Promise.resolve([{ accountId: "cred1", label: "openai-codex me@x.test" }]),
    credential: () => Promise.resolve("cred1"),
    config: () => config.savedResets,
    client,
    now: () => clock,
    intervalMs: 1_000_000,
  });
  const notices = () => {
    client.flush();
    return Object.values(client.get().entities.blocks)
      .map((block) => block.text)
      .join("\n");
  };
  const advance = (h: number) => (clock += h * 3_600_000);
  return { fake, auto, notices, pauses, advance };
}

describe("pickCredit", () => {
  it("takes the credit for the blocked window, soonest expiry first", () => {
    const credits = [
      { id: "a", title: null, window: "5h", expiresAt: hours(1) },
      { id: "b", title: null, window: "weekly", expiresAt: hours(50) },
      { id: "c", title: null, window: "weekly", expiresAt: hours(10) },
      { id: "d", title: null, window: "weekly", expiresAt: null },
    ];
    expect(pickCredit(credits, "weekly")?.id).toBe("c");
    expect(pickCredit(credits, "monthly")?.id).toBe("a");
    expect(pickCredit([], "weekly")).toBeUndefined();
  });
});

describe("automatic saved resets", () => {
  it("spends nothing and announces nothing far from expiry by default", async () => {
    const t = setup({});
    await t.auto.tick();
    t.auto.stop();
    expect(t.fake.spends).toEqual([]);
    expect(t.notices()).not.toContain("expires in");
  });

  it("spends one reset once a block has lasted the set minutes", async () => {
    const t = setup({ autoSpendAfterMinutes: 90 });
    await t.auto.tick();
    await t.auto.tick();
    t.auto.stop();
    expect(t.fake.spends).toEqual([["cred1", "c1"]]);
    expect(t.notices()).toContain("Automatic:");
  });

  it("waits while the block is shorter than the set minutes", async () => {
    const t = setup({ autoSpendAfterMinutes: 180 });
    await t.auto.tick();
    t.auto.stop();
    expect(t.fake.spends).toEqual([]);
  });

  it("keeps the reserve and says so", async () => {
    const t = setup({ autoSpendAfterMinutes: 30, keepInReserve: 2 });
    await t.auto.tick();
    t.auto.stop();
    expect(t.fake.spends).toEqual([]);
    expect(t.notices()).toContain("kept in reserve");
  });

  it("does nothing while saved resets are off", async () => {
    const t = setup({ autoSpendAfterMinutes: 30 }, { saved: false });
    await t.auto.tick();
    t.auto.stop();
    expect(t.fake.lists).toEqual([]);
    expect(t.fake.spends).toEqual([]);
  });

  it("does not retry a failed spend for the same block", async () => {
    const fake = new FakeResets();
    fake.spendError = "saved resets for cred1: http 500";
    const t = setup({ autoSpendAfterMinutes: 30 }, { fake });
    await t.auto.tick();
    await t.auto.tick();
    t.auto.stop();
    expect(fake.spends).toHaveLength(1);
    expect(t.notices()).toContain("http 500");
  });

  it("notifies once before a reset expires, without spending", async () => {
    const fake = new FakeResets();
    fake.resets = {
      ...fake.resets,
      credits: [{ id: "c1", title: null, window: "weekly", expiresAt: hours(10) }],
    };
    const t = setup({}, { fake, paused: false });
    await t.auto.tick();
    t.auto.stop();
    expect(t.notices()).toContain("expires in 10 h");
    expect(fake.spends).toEqual([]);
  });

  it("does not notify when the notice is switched off", async () => {
    const fake = new FakeResets();
    fake.resets = {
      ...fake.resets,
      credits: [{ id: "c1", title: null, window: "weekly", expiresAt: hours(10) }],
    };
    const t = setup({ notifyBeforeExpiry: false }, { fake, paused: false });
    await t.auto.tick();
    t.auto.stop();
    expect(t.notices()).not.toContain("expires in");
  });

  it("salvages a reset inside the spend-before-expiry hours, reserve or not", async () => {
    const fake = new FakeResets();
    fake.resets = {
      ...fake.resets,
      credits: [
        { id: "soon", title: null, window: "weekly", expiresAt: hours(3) },
        { id: "later", title: null, window: "weekly", expiresAt: hours(40) },
      ],
    };
    const t = setup({ salvageExpiring: true, keepInReserve: 5 }, { fake, paused: false });
    await t.auto.tick();
    t.auto.stop();
    expect(fake.spends).toEqual([["cred1", "soon"]]);
  });

  it("still salvages a reset it has already announced, and only once", async () => {
    const fake = new FakeResets();
    fake.resets = {
      ...fake.resets,
      credits: [{ id: "c1", title: null, window: "weekly", expiresAt: hours(10) }],
    };
    const t = setup({ salvageExpiring: true }, { fake, paused: false });
    await t.auto.tick();
    expect(t.notices()).toContain("expires in 10 h");
    expect(fake.spends).toEqual([]);
    t.advance(7);
    await t.auto.tick();
    t.advance(1);
    await t.auto.tick();
    t.auto.stop();
    expect(fake.spends).toEqual([["cred1", "c1"]]);
  });

  it("does not spend the same reset for a block and again as salvage", async () => {
    const fake = new FakeResets();
    fake.spendError = "saved resets for cred1: http 500";
    fake.resets = {
      ...fake.resets,
      credits: [{ id: "c1", title: null, window: "weekly", expiresAt: hours(3) }],
    };
    const t = setup({ autoSpendAfterMinutes: 30, salvageExpiring: true }, { fake });
    await t.auto.tick();
    t.auto.stop();
    expect(fake.spends).toEqual([["cred1", "c1"]]);
  });

  it("never salvages while the switch is off, however close the expiry", async () => {
    const fake = new FakeResets();
    fake.resets = {
      ...fake.resets,
      credits: [{ id: "c1", title: null, window: null, expiresAt: hours(1) }],
    };
    const t = setup({}, { fake, paused: false });
    await t.auto.tick();
    t.auto.stop();
    expect(fake.spends).toEqual([]);
  });
});
