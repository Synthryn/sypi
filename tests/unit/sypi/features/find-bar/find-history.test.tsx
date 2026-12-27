import { afterEach, describe, expect, it } from "vitest";
import { FIND_OPEN } from "../../../../../apps/sypi/src/features/find-bar/index.tsx";
import { live, mountFind, StoredHistory } from "./find-fixture.tsx";

let mounted: Awaited<ReturnType<typeof mountFind>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

async function mount(...args: Parameters<typeof mountFind>) {
  mounted = await mountFind(...args);
  return mounted;
}

describe("find bar and saved history", () => {
  it("Enter loads older pages until it finds a match that is not loaded yet", async () => {
    const history = new StoredHistory(40);
    const t = await mount(history, 12);
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("saved message 11");
    await t.settle();
    expect(t.view.frame()).toContain("No results");
    expect(history.calls).toBe(0);
    await t.view.user.keyboard("{Enter}");
    for (let i = 0; i < 5; i++) await t.settle();
    expect(t.view.frame()).toContain("1 of 1");
    expect(t.view.frame()).toContain("saved message 11");
    // Each page holds 8 messages: the match sits in the second page back.
    expect(history.calls).toBeGreaterThanOrEqual(3);
  });

  it("reaches a match so far back that older pages push newer ones out", async () => {
    const t = await mount(new StoredHistory(140), 12);
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("saved message 9");
    // Whole words, so 90 to 99 do not match.
    await t.view.user.keyboard("\u001bd");
    await t.settle();
    await t.view.user.keyboard("{Enter}");
    for (let i = 0; i < 40 && !t.view.frame().includes("1 of 1"); i++) await t.settle();
    expect(t.view.frame()).toContain("1 of 1");
    expect(t.view.frame()).toMatch(/saved message 9\b/u);
  });

  it("the pages one jump may load are a setting", async () => {
    const history = new StoredHistory(40);
    const t = await mount(history, 12, { find: { olderPages: 1 } });
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("saved message 11");
    await t.view.user.keyboard("{Enter}");
    for (let i = 0; i < 5; i++) await t.settle();
    expect(history.calls).toBe(1);
    expect(t.view.frame()).toContain("No results");
  });
});

describe("find bar on a long session", () => {
  it("searches while typing and steps through a thousand messages", async () => {
    const history = new StoredHistory(0);
    const t = await mount(history, 0);
    t.client.push(
      ...Array.from({ length: 1_000 }, (_, i) =>
        live(`p${i}`, i % 250 === 7 ? `special banana ${i}` : `message number ${i}`),
      ).flat(),
    );
    t.client.flush();
    await t.settle();
    await t.actions.run(FIND_OPEN);
    await t.settle();
    await t.view.user.keyboard("banana");
    await t.settle();
    expect(t.view.frame()).toContain("4 of 4");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.view.frame()).toContain("1 of 4");
    expect(t.view.frame()).toContain("special banana 7");
  });
});
