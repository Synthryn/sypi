import { describe, expect, it } from "vitest";
import { freshRoot, mountTour } from "./harness.tsx";

async function mountWithFocusAction() {
  const calls: string[] = [];
  const t = await mountTour(freshRoot(), {
    before: ({ actions }) => {
      actions.provide({
        id: "composer.focus",
        title: "Focus the composer",
        palette: false,
        run: () => void calls.push("focus"),
      });
    },
  });
  await t.settle();
  return { ...t, calls };
}

describe("tour focus", () => {
  it("skipping the tour hands the focus to the composer once it is gone", async () => {
    const t = await mountWithFocusAction();
    await t.actions.run("tour.run");
    await t.settle();
    expect(t.calls).toHaveLength(0);
    await t.keys("{Escape}");
    expect(t.frame()).not.toContain("1 of 10");
    expect(t.calls).toHaveLength(1);
  });

  it("finishing the tour hands focus back too, and walking its steps does not", async () => {
    const t = await mountWithFocusAction();
    await t.set("tour.steps", "welcome,composer");
    await t.actions.run("tour.run");
    await t.settle();
    await t.keys("{Enter}");
    expect(t.calls).toHaveLength(0);
    await t.keys("{Enter}");
    expect(t.calls).toHaveLength(1);
  });
});
