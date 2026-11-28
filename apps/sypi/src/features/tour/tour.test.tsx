import { describe, expect, it } from "vitest";
import { colOf, freshRoot, mountTour, rowOf } from "./harness.tsx";

const TITLES = [
  "Welcome to SyPi",
  "The conversation",
  "The composer",
  "Approvals",
  "The status line",
  "The left sidebar",
  "The right sidebar",
  "The command palette",
  "Settings",
  "Extensions",
];

describe("guided tour", () => {
  it("starts when onboarding finishes, walks every callout, and finishing is remembered", async () => {
    const root = freshRoot();
    const t = await mountTour(root);
    expect(t.frame()).not.toContain("1 of 10");
    await t.set("onboarding.done", true);
    expect(t.frame()).toContain("1 of 10");
    for (const [at, title] of TITLES.entries()) {
      expect(t.frame()).toContain(title);
      expect(t.frame()).toContain(`${at + 1} of 10`);
      if (at < TITLES.length - 1) await t.keys("{ArrowRight}");
    }
    expect(t.frame()).toContain("Done");
    expect(t.written()).not.toContain("[tour]");
    await t.keys("{Enter}");
    expect(t.frame()).not.toContain("10 of 10");
    expect(t.written()).toMatch(/\[tour\]\s+done = true/u);

    const restarted = await mountTour(root);
    await restarted.set("onboarding.done", false);
    await restarted.set("onboarding.done", true);
    expect(restarted.frame()).not.toContain("1 of 10");
  });

  it("does not start for a fixture run or when the setting is off", async () => {
    const fixture = await mountTour(freshRoot(), { auto: false });
    await fixture.set("onboarding.done", true);
    expect(fixture.frame()).not.toContain("1 of 10");
    const off = await mountTour(freshRoot());
    await off.set("tour.auto", false);
    await off.set("onboarding.done", true);
    expect(off.frame()).not.toContain("1 of 10");
  });

  it("goes back, and Escape leaves and is remembered", async () => {
    const t = await mountTour(freshRoot());
    await t.actions.run("tour.run");
    await t.settle();
    await t.keys("{ArrowRight}{ArrowRight}");
    expect(t.frame()).toContain("3 of 10");
    await t.keys("{ArrowLeft}");
    expect(t.frame()).toContain("2 of 10");
    expect(t.frame()).toContain("The conversation");
    await t.keys("{Escape}");
    expect(t.frame()).not.toContain("2 of 10");
    expect(t.written()).toMatch(/\[tour\]\s+done = true/u);
  });

  it("the buttons work like the keys", async () => {
    const t = await mountTour(freshRoot());
    await t.actions.run("tour.run");
    await t.settle();
    await t.view.user.press(t.view.getByText("Next"));
    expect(t.frame()).toContain("2 of 10");
    await t.view.user.press(t.view.getByText("Back"));
    expect(t.frame()).toContain("1 of 10");
    await t.view.user.press(t.view.getByText("Skip tour"));
    expect(t.frame()).not.toContain("1 of 10");
  });

  it("/tour runs it again after it was seen", async () => {
    const t = await mountTour(freshRoot());
    await t.settle();
    await t.actions.run("tour.run");
    await t.settle();
    await t.keys("{Escape}");
    await t.actions.run("tour.run");
    await t.settle();
    expect(t.frame()).toContain("1 of 10");
    expect(t.frame()).toContain("Welcome to SyPi");
  });

  it("which steps show, their wording and the labels are settings", async () => {
    const t = await mountTour(freshRoot());
    await t.set("tour.steps", "palette,composer");
    await t.set("tour.paletteTitle", "Find anything");
    await t.set("tour.next", "Go on");
    await t.actions.run("tour.run");
    await t.settle();
    expect(t.frame()).toContain("1 of 2");
    expect(t.frame()).toContain("Find anything");
    expect(t.frame()).toContain("Go on");
    expect(t.frame()).toContain("ctrl+shift+p");
  });

  it("sits above the composer on a wide window and centres on a narrow one", async () => {
    const wide = await mountTour(freshRoot(), { rows: 40, columns: 120 });
    await wide.set("tour.steps", "composer");
    await wide.actions.run("tour.run");
    await wide.settle();
    const above = rowOf(wide.frame(), "The composer");

    const narrow = await mountTour(freshRoot(), { rows: 40, columns: 60 });
    await narrow.set("tour.steps", "composer");
    await narrow.actions.run("tour.run");
    await narrow.settle();
    const title = rowOf(narrow.frame(), "The composer");
    expect(above).toBeGreaterThan(title);
    expect(narrow.frame()).toContain("Back");
  });

  it("points at the sidebar beside it, or centres with a note when it is not on screen", async () => {
    const wide = await mountTour(freshRoot(), { rows: 30, columns: 150, drawn: ["sidebar.left"] });
    await wide.set("tour.steps", "sidebarLeft");
    await wide.actions.run("tour.run");
    await wide.settle();
    expect(colOf(wide.frame(), "The left sidebar")).toBeGreaterThanOrEqual(28);
    expect(wide.frame()).not.toContain("Not visible");

    const empty = await mountTour(freshRoot(), { rows: 30, columns: 150 });
    await empty.set("tour.steps", "sidebarLeft");
    await empty.actions.run("tour.run");
    await empty.settle();
    expect(empty.frame()).toContain("Not visible at this window size");

    const small = await mountTour(freshRoot(), { rows: 30, columns: 90 });
    await small.set("tour.steps", "sidebarLeft");
    await small.actions.run("tour.run");
    await small.settle();
    expect(small.frame()).toContain("Not visible at this window size");
    expect(colOf(small.frame(), "The left sidebar")).toBeGreaterThan(10);
  });

  it("centres every card on a short window so none is cut off", async () => {
    const t = await mountTour(freshRoot(), { rows: 24, columns: 120 });
    await t.set("tour.steps", "approvals");
    await t.actions.run("tour.run");
    await t.settle();
    expect(t.frame()).toContain("Approvals");
    const centred = rowOf(t.frame(), "Skip tour");
    expect(centred).toBeGreaterThan(12);
    await t.set("tour.centerBelowRows", 10);
    expect(rowOf(t.frame(), "Skip tour")).toBeLessThan(centred);
  });
});
