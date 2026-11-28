import { afterEach, describe, expect, it } from "vitest";
import { mountTabs, type TabsHarness } from "./harness.tsx";

let t: TabsHarness | undefined;
afterEach(async () => {
  await t?.m.view.unmount();
  t = undefined;
});

/** Three sessions open; the third is shown. */
async function three(settings: Record<string, Record<string, unknown>> = {}) {
  const h = await mountTabs({ settings });
  t = h;
  h.open("s1", "Default", "alpha");
  h.open("s2", "Default", "bravo");
  h.open("s3", "Default", "charlie");
  await h.m.settle();
  return h;
}
const dots = (h: TabsHarness): number => h.text().split("\u25CF").length - 1;

describe("attention dots", () => {
  it("an approval waiting in a background tab shows a dot, and the dot goes with the approval", async () => {
    const h = await three();
    expect(dots(h)).toBe(0);
    h.approval("s1", "a1");
    await h.m.settle();
    expect(dots(h)).toBe(1);
    expect(h.text().indexOf("\u25CF")).toBeLessThan(h.text().indexOf("alpha"));
    h.m.emit({
      sessionId: "s1",
      seq: 99,
      type: "approval.resolved",
      approvalId: "a1",
      approved: true,
    });
    await h.m.settle();
    expect(dots(h)).toBe(0);
  });

  it("the shown tab needs no dot: its approval is on screen already", async () => {
    const h = await three();
    h.approval("s3", "a2");
    await h.m.settle();
    expect(dots(h)).toBe(0);
  });

  it("a question waiting in the background counts the same", async () => {
    const h = await three();
    h.ask("s2", "which one?");
    await h.m.settle();
    expect(dots(h)).toBe(1);
  });

  it("a run that ends in the background leaves a dot until the tab is shown", async () => {
    const h = await three();
    h.run("s1", "r1");
    h.run("s1", "r1", "done");
    await h.m.settle();
    expect(dots(h)).toBe(1);
    await h.click("alpha");
    await h.m.settle();
    expect(dots(h)).toBe(0);
  });

  it("a run that ends in the shown tab, or is cancelled, leaves no dot", async () => {
    const h = await three();
    h.run("s3", "r1", "done");
    h.run("s2", "r2", "cancelled");
    await h.m.settle();
    expect(dots(h)).toBe(0);
  });

  it("a run that ended while its tab was shown leaves no dot after leaving it", async () => {
    const h = await mountTabs();
    t = h;
    h.open("s1", "Default", "alpha");
    h.run("s1", "r0", "done");
    h.open("s2", "Default", "bravo");
    await h.m.settle();
    expect(dots(h)).toBe(0);
  });

  it("the dot is the glyph the settings name", async () => {
    const h = await three({ sessionTabs: { dot: "*" } });
    h.approval("s1", "a1");
    await h.m.settle();
    expect(h.text()).toContain("* alpha");
  });
});

describe("running spinner", () => {
  it("shows the first frame beside a running session and takes it away when the run ends", async () => {
    const h = await three({ sessionTabs: { spinner: "xy" } });
    h.run("s1", "r1");
    await h.m.settle();
    expect(h.text()).toContain("x alpha");
    h.m.emit({ sessionId: "s1", seq: 98, type: "run.finished", runId: "r1", status: "done" });
    await h.m.settle();
    expect(h.text()).not.toContain("x alpha");
  });

  it("steps through the frames on the shared frame clock", async () => {
    const h = await three({ sessionTabs: { spinner: "xy", spinnerMs: 40 } });
    h.run("s1", "r1");
    await h.m.settle();
    const seen = new Set<string>();
    for (let step = 0; step < 40 && seen.size < 2; step++) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await h.m.settle();
      seen.add(/([xy]) alpha/u.exec(h.text())?.[1] ?? "");
    }
    expect(seen).toEqual(new Set(["x", "y"]));
  });

  it("reduce motion holds the first frame", async () => {
    const h = await three({
      sessionTabs: { spinner: "xy", spinnerMs: 40 },
      progress: { reduceMotion: true },
    });
    h.run("s1", "r1");
    await h.m.settle();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await h.m.settle();
    expect(h.text()).toContain("x alpha");
  });
});
