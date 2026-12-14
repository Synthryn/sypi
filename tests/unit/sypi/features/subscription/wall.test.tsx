import { afterEach, describe, expect, it } from "vitest";
import type { SubscriptionPauseView } from "../../../../../packages/protocol/src/subscription-pause.ts";
import { createSubscriptionSource } from "../../../../../apps/sypi/src/runtime/subscription.ts";
import { subscriptionFeature } from "../../../../../apps/sypi/src/features/subscription/index.ts";
import { mountFeature } from "../testing.tsx";
import { FakeResets } from "../usage/resets.test.tsx";

const PAUSE: SubscriptionPauseView = {
  key: "openai-codex\u0000me@x.test",
  provider: "openai-codex",
  accountId: "me@x.test",
  plan: "plus",
  window: "5h",
  pausedAt: "2026-11-22T12:00:00Z",
  resetsAt: "2026-11-22T13:00:00Z",
  resumeAt: "2026-11-22T13:00:00Z",
};

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
});

async function mount(fake: FakeResets, enabled: boolean) {
  const source = createSubscriptionSource(() => Promise.resolve({ ok: true }));
  const { feature } = subscriptionFeature({
    source,
    resets: () => fake,
    credential: () => Promise.resolve("cred1"),
  });
  const m = await mountFeature(feature, ["stop"], {
    settings: { usage: { savedResets: enabled } },
  });
  unmount = () => m.view.unmount();
  m.client.switchSession("s1");
  m.emit({ sessionId: "s1", seq: 1, type: "session.opened", title: "t" });
  const notices = () => {
    m.client.flush();
    return Object.values(m.client.get().entities.blocks)
      .map((block) => block.text)
      .join("\n");
  };
  const hit = async () => {
    source.pauses.set([PAUSE]);
    await m.settle();
  };
  return { hit, notices, source, m };
}

describe("rate-limit wall with saved resets", () => {
  it("offers the choice and never spends", async () => {
    const fake = new FakeResets();
    const t = await mount(fake, true);
    await t.hit();
    expect(fake.lists).toEqual(["cred1"]);
    expect(t.notices()).toContain(
      "2 saved resets on openai-codex me@x.test — /usage reset to spend",
    );
    expect(fake.spends).toEqual([]);
    expect(t.source.pauses.get()).toEqual([PAUSE]);
  });

  it("reads nothing and posts nothing while the setting is off", async () => {
    const fake = new FakeResets();
    const t = await mount(fake, false);
    await t.hit();
    expect(fake.lists).toEqual([]);
    expect(t.notices()).not.toContain("saved resets");
  });

  it("names a failed lookup and leaves the pause as it was", async () => {
    const fake = new FakeResets();
    fake.listError = "saved resets for cred1: http 503";
    const t = await mount(fake, true);
    await t.hit();
    expect(t.notices()).toContain("saved resets for openai-codex me@x.test: http 503");
    expect(t.source.pauses.get()).toEqual([PAUSE]);
    expect(fake.spends).toEqual([]);
  });
});
