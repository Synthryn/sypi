import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { ModelsSource } from "../../../../../apps/sypi/src/runtime/models.ts";
import type {
  AccountResets,
  ResetsSource,
  SpendOutcome,
} from "../../../../../apps/sypi/src/runtime/resets.ts";
import { usageFeature, USAGE_OPEN } from "../../../../../apps/sypi/src/features/usage/index.tsx";
import { createResets } from "../../../../../apps/sypi/src/features/usage/resets-model.ts";
import type { SavedResetsConfig } from "../../../../../apps/sypi/src/config/domains/saved-resets.ts";
import { mountFeature } from "../testing.tsx";

export class FakeResets implements ResetsSource {
  readonly lists: string[] = [];
  readonly spends: [string, string][] = [];
  listError: string | undefined;
  outcome: SpendOutcome = "reset";
  spendError: string | undefined;
  resets: AccountResets = {
    accountId: "cred1",
    provider: "openai-codex",
    available: 2,
    credits: [
      { id: "c1", title: "Weekly reset", window: "weekly", expiresAt: "2027-01-02" },
      { id: "c2", title: null, window: null, expiresAt: null },
    ],
  };
  list(accountId: string): Promise<AccountResets> {
    this.lists.push(accountId);
    return this.listError === undefined
      ? Promise.resolve(this.resets)
      : Promise.reject(new Error(this.listError));
  }
  spend(accountId: string, creditId: string): Promise<SpendOutcome> {
    this.spends.push([accountId, creditId]);
    return this.spendError === undefined
      ? Promise.resolve(this.outcome)
      : Promise.reject(new Error(this.spendError));
  }
}

export const models = {
  providers: () =>
    Promise.resolve({
      ok: true,
      providers: [
        {
          id: "openai-codex",
          accounts: [
            { accountId: "me@x.test", credentialId: "cred1", billing: "subscription" },
            { accountId: "key", credentialId: "cred9", billing: "API billing" },
          ],
        },
      ],
    }),
} as unknown as Pick<ModelsSource, "providers">;

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

async function mount(fake: FakeResets, enabled: boolean) {
  const m = await mountFeature(
    usageFeature({ control: {} as RuntimeControl, resets: () => fake, models }),
    ["transcript", "composer"],
    { columns: 140, settings: { usage: { savedResets: enabled } } },
  );
  unmounts.push(() => m.view.unmount());
  const flat = () => m.view.frame().replaceAll(/\s+/gu, " ");
  const keys = async (text: string) => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  return { ...m, flat, keys };
}

describe("saved resets in /usage", () => {
  it("sends no resets request at all while the setting is off", async () => {
    const fake = new FakeResets();
    const m = await mount(fake, false);
    await m.actions.run(USAGE_OPEN);
    await m.actions.run(USAGE_OPEN, "reset");
    await m.settle();
    expect(fake.lists).toEqual([]);
    expect(fake.spends).toEqual([]);
    expect(m.flat()).not.toContain("Saved resets");
  });

  it("lists each subscription account's resets: title, expiry and how many are available", async () => {
    const fake = new FakeResets();
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN);
    await m.settle();
    expect(fake.lists).toEqual(["cred1"]);
    expect(m.flat()).toContain("openai-codex me@x.test: 2 available");
    expect(m.flat()).toContain("Weekly reset · the weekly limit · expires 2027-01-02");
  });

  it("names the account and the failure when the endpoint errors", async () => {
    const fake = new FakeResets();
    fake.listError = "saved resets for cred1: http 503";
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN);
    await m.settle();
    expect(m.flat()).toContain("saved resets for openai-codex me@x.test: http 503");
    expect(m.flat()).not.toContain("cred1");
  });

  it("keeps a failure that names a different account intact", async () => {
    const fake = new FakeResets();
    fake.listError = "saved resets for cred2: http 503";
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN);
    await m.settle();
    expect(m.flat()).toContain(
      "saved resets for openai-codex me@x.test: saved resets for cred2: http 503",
    );
  });

  it("confirm copy names account, provider, window and 1 of N; cancel sends nothing", async () => {
    const fake = new FakeResets();
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN, "reset");
    await m.settle();
    await m.keys("{Enter}");
    expect(m.flat()).toContain(
      "Spend a saved reset on openai-codex me@x.test? It clears the weekly limit and spends 1 of 2 saved resets. This cannot be undone.",
    );
    expect(fake.spends).toEqual([]);
    await m.keys("{Escape}");
    await m.keys("{Escape}");
    expect(fake.spends).toEqual([]);
  });

  it("picking alone spends nothing; only the confirmation sends the request, once", async () => {
    const fake = new FakeResets();
    const m = await mount(fake, true);
    await m.actions.run("usage.resetSpend");
    await m.settle();
    await m.keys("{ArrowDown}");
    await m.keys("{Enter}");
    expect(fake.spends).toEqual([]);
    await m.keys("{Enter}");
    expect(fake.spends).toEqual([["cred1", "c2"]]);
    expect(m.flat()).toContain(
      "Saved reset spent on openai-codex me@x.test: its limit was cleared",
    );
  });

  it("says which window was cleared when the provider names one", async () => {
    const fake = new FakeResets();
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN, "reset");
    await m.settle();
    await m.keys("{Enter}");
    await m.keys("{Enter}");
    expect(fake.spends).toEqual([["cred1", "c1"]]);
    expect(m.flat()).toContain(
      "Saved reset spent on openai-codex me@x.test: the weekly limit cleared",
    );
  });

  it("spends the credit that was confirmed even if a reload lands first", async () => {
    const fake = new FakeResets();
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN, "reset");
    await m.settle();
    await m.keys("{ArrowDown}");
    await m.keys("{Enter}");
    fake.resets = {
      ...fake.resets,
      credits: [{ id: "c9", title: null, window: null, expiresAt: null }],
    };
    await m.actions.run(USAGE_OPEN);
    await m.settle();
    await m.keys("{Enter}");
    expect(fake.spends).toEqual([["cred1", "c2"]]);
  });

  it("shows the named failure of a spend and the per-code outcome", async () => {
    const fake = new FakeResets();
    fake.spendError = "saved resets for cred1: provider said http_500";
    const m = await mount(fake, true);
    await m.actions.run(USAGE_OPEN, "reset");
    await m.settle();
    await m.keys("{Enter}");
    await m.keys("{Enter}");
    expect(m.flat()).toContain(
      "spending a saved reset on openai-codex me@x.test failed: provider said http_500",
    );
  });
});

describe("resets model failures", () => {
  const texts = {
    enabled: true,
    noCredit: "no credit",
    anyWindow: "any",
    windowName: "{window}",
    reset: "{account} reset",
  };
  const config = () => texts as SavedResetsConfig;
  const account = { accountId: "cred1", label: "me" };

  it("keeps the account-listing error instead of saying there is no credit", async () => {
    const model = createResets({
      source: () => new FakeResets(),
      accounts: () => Promise.reject(new Error("runtime is gone")),
      config,
    });
    await model.startPick();
    expect(model.state.get().message).toBe("runtime is gone");
  });

  it("keeps the result of a spent reset when the reload fails", async () => {
    const fake = new FakeResets();
    let gone = false;
    const model = createResets({
      source: () => fake,
      accounts: () =>
        gone ? Promise.reject(new Error("runtime is gone")) : Promise.resolve([account]),
      config,
    });
    await model.startPick();
    model.choose();
    gone = true;
    await model.confirm();
    expect(fake.spends).toHaveLength(1);
    expect(model.state.get().message).toContain("me");
    expect(model.state.get().message).not.toBe("runtime is gone");
  });
});
