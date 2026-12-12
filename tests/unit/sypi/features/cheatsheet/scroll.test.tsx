import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  cheatsheetFeature,
  CHEATSHEET_OPEN,
} from "../../../../../apps/sypi/src/features/cheatsheet/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** The sheet over thirty actions, in a window too short to show them all. */
async function openSheet() {
  const m = await mountFeature(cheatsheetFeature, ["palette"], {
    settings: { progress: { reduceMotion: true } },
    columns: 80,
    rows: 24,
    before: ({ actions }) => {
      actions.register({ id: CHEATSHEET_OPEN, title: "Hotkeys", keys: ["f1"], run: () => {} });
      for (let n = 10; n < 40; n++)
        actions.register({ id: `demo.a${n}`, title: `Action ${n}`, run: () => {} });
    },
  });
  unmount = () => m.view.unmount();
  await m.actions.run(CHEATSHEET_OPEN);
  await m.settle();
  return m;
}

describe("shortcut sheet scrolling from the search box", () => {
  it("scrolls the list with the arrow and page keys", async () => {
    const m = await openSheet();
    expect(m.view.frame()).toContain("Action 10");
    expect(m.view.frame()).not.toContain("Action 39");
    // The sheet's group heading, its own row, then the first action.
    await m.view.user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    await m.settle();
    expect(m.view.frame()).not.toContain("Action 10");
    expect(m.view.frame()).toContain("Action 11");
    await m.view.user.keyboard("{PageDown}{PageDown}{PageDown}{PageDown}");
    await m.settle();
    expect(m.view.frame()).toContain("Action 39");
    await m.view.user.keyboard("{PageUp}{PageUp}{PageUp}{PageUp}{PageUp}");
    await m.settle();
    expect(m.view.frame()).toContain("Action 10");
  });

  it("comes back at once from keys pressed past the end", async () => {
    const m = await openSheet();
    await m.view.user.keyboard("{PageDown}{PageDown}{PageDown}{PageDown}{PageDown}{PageDown}");
    await m.settle();
    await m.view.user.keyboard("{PageDown}{PageDown}");
    await m.settle();
    expect(m.view.frame()).toContain("Action 39");
    await m.view.user.keyboard("{PageUp}");
    await m.settle();
    expect(m.view.frame()).toContain("Action 26");
    expect(m.view.frame()).not.toContain("Action 39");
  });

  it("goes on from where the wheel left the list, not from the last key", async () => {
    const m = await openSheet();
    await m.view.user.keyboard("{PageDown}{PageDown}{PageDown}");
    await m.settle();
    expect(m.view.frame()).toContain("Action 30");
    await m.view.user.scroll(m.view.getByText(/Action 30/u), -20);
    await m.settle();
    expect(m.view.frame()).toContain("Action 10");
    await m.view.user.keyboard("{ArrowDown}");
    await m.settle();
    expect(m.view.frame()).toContain("Action 15");
    expect(m.view.frame()).not.toContain("Action 30");
  });

  it("still types into the search box after scrolling", async () => {
    const m = await openSheet();
    await m.view.user.keyboard("{PageDown}");
    await m.settle();
    await m.view.user.keyboard("Action 37");
    await m.settle();
    expect(m.view.frame()).toContain("Action 37");
    expect(m.view.frame()).not.toContain("Action 36");
  });
});
