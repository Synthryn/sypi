import { afterEach, describe, expect, it } from "vitest";
import { memoryTabs, mountTabs, type TabsHarness } from "./harness.tsx";

let t: TabsHarness | undefined;
afterEach(async () => {
  await t?.m.view.unmount();
  t = undefined;
});

const saved = (text: string | undefined): string[] =>
  (JSON.parse(text ?? "{}") as { tabs?: { id: string }[] }).tabs?.map((tab) => tab.id) ?? [];

describe("tabs between runs", () => {
  it("writes the open tabs as they change, in their order", async () => {
    const storage = memoryTabs();
    const h = await mountTabs({ storage });
    t = h;
    h.open("s1", "Default", "alpha");
    h.open("s2", "Default", "bravo");
    await h.m.actions.run("tabs.moveLeft");
    expect(saved(storage.text)).toEqual(["s2", "s1"]);
    await h.m.actions.run("tabs.close");
    expect(saved(storage.text)).toEqual(["s1"]);
  });

  it("a new run shows the saved tabs before any session is loaded, and a click resumes one", async () => {
    const storage = memoryTabs();
    const first = await mountTabs({ storage });
    first.open("s1", "Default", "alpha");
    first.open("s2", "Default", "bravo");
    await first.m.view.unmount();

    const h = await mountTabs({ storage });
    t = h;
    h.open("s2", "Default");
    await h.m.settle();
    expect(h.text()).toContain("alpha");
    expect(h.text()).toContain("bravo");
    await h.click("alpha");
    expect(h.resumed).toEqual(["s1"]);
    expect(h.shown()).toBe("s1");
  });

  it("the restore setting leaves the file alone and starts with no tabs", async () => {
    const storage = memoryTabs(JSON.stringify({ tabs: [{ id: "s1", title: "alpha", label: "" }] }));
    const h = await mountTabs({ storage, settings: { sessionTabs: { restore: false } } });
    t = h;
    h.open("s2", "Default", "bravo");
    await h.m.settle();
    expect(h.text()).not.toContain("alpha");
    expect(saved(storage.text)).toEqual(["s1"]);
  });

  it("holds to the most-tabs setting by closing the oldest idle tab", async () => {
    const h = await mountTabs({ settings: { sessionTabs: { maxTabs: 2 } } });
    t = h;
    h.open("s1", "Default", "alpha");
    h.open("s2", "Default", "bravo");
    h.open("s3", "Default", "charlie");
    await h.m.settle();
    expect(h.text()).not.toContain("alpha");
    expect(h.text()).toContain("bravo");
    expect(h.text()).toContain("charlie");
  });
});

describe("overflow", () => {
  async function many(columns: number) {
    const h = await mountTabs({ columns, settings: { sessionTabs: { collapseBelow: 0 } } });
    t = h;
    for (let n = 1; n <= 8; n++) h.open(`s${n}`, "Default", `task ${n} to do`);
    await h.m.settle();
    return h;
  }

  it("scrolls behind arrows when the tabs do not fit, keeping the shown tab in sight", async () => {
    const h = await many(50);
    expect(h.text()).toContain("\u2039");
    expect(h.text()).toContain("task 8 to do");
    expect(h.text()).not.toContain("task 1 to do");
    await h.m.actions.run("tabs.goto.1");
    await h.m.settle();
    expect(h.text()).toContain("task 1 to do");
    expect(h.text()).not.toContain("task 8 to do");
  });

  it("the arrows move the window without changing the shown tab", async () => {
    const h = await many(50);
    await h.click("\u2039");
    await h.m.settle();
    expect(h.text()).toContain("task 7 to do");
    expect(h.shown()).toBe("s8");
    await h.click("\u203A");
    await h.m.settle();
    expect(h.text()).toContain("task 8 to do");
  });

  it("draws no arrows when everything fits", async () => {
    const h = await many(400);
    expect(h.text()).not.toContain("\u2039");
    expect(h.text()).toContain("task 1 to do");
  });
});
