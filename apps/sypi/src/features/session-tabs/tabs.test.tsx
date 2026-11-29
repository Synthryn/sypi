import { afterEach, describe, expect, it } from "vitest";
import { keyBindings } from "../../actions/defaults.ts";
import { configWith } from "../testing.tsx";
import { tabsGoto } from "./actions.ts";
import { mountTabs, type TabsHarness } from "./harness.tsx";

let t: TabsHarness | undefined;
afterEach(async () => {
  await t?.m.view.unmount();
  t = undefined;
});

/** Two sessions open with real requests; the second one is shown. */
async function two(settings: Record<string, Record<string, unknown>> = {}) {
  const h = await mountTabs({ settings });
  t = h;
  h.open("s1", "Default", "fix the build");
  h.open("s2", "Default", "write the docs");
  await h.m.settle();
  return h;
}

describe("the tab strip", () => {
  it("stays away while one session is open, and shows every session once there are two", async () => {
    const h = await mountTabs();
    t = h;
    h.open("s1", "Default", "fix the build");
    await h.m.settle();
    expect(h.text()).not.toContain("fix the build");
    h.open("s2", "Default", "write the docs");
    await h.m.settle();
    expect(h.text()).toContain("fix the build");
    expect(h.text()).toContain("write the docs");
    expect(h.text()).toContain("\u271a");
  });

  it("the auto-hide setting keeps the strip with one session", async () => {
    const h = await mountTabs({ settings: { sessionTabs: { autoHide: false } } });
    t = h;
    h.open("s1", "Default", "fix the build");
    await h.m.settle();
    expect(h.text()).toContain("fix the build");
  });

  it("the position setting turns it off", async () => {
    const h = await two({ sessionTabs: { position: "off" } });
    expect(h.text()).not.toContain("fix the build");
  });

  it("names tabs by request or by session name, as set, cut to the length setting", async () => {
    const h = await two({ sessionTabs: { titleFrom: "session" } });
    expect(h.text()).toContain("Default");
    expect(h.text()).not.toContain("fix the build");
    await h.m.view.unmount();
    const cut = await two({ sessionTabs: { maxTitle: 6 } });
    expect(cut.text()).toContain("fix t\u2026");
  });

  it("the label settings change what is drawn", async () => {
    const h = await two({ sessionTabs: { closeLabel: "X", showClose: true } });
    expect(h.text().match(/X/gu)).toHaveLength(2);
    await h.m.view.unmount();
    const bare = await two({ sessionTabs: { showNew: false, showClose: false } });
    expect(bare.text()).not.toContain("\u271a");
    expect(bare.text()).not.toContain("\u00D7");
  });
});

describe("switching and closing", () => {
  it("a click switches through the session resume path", async () => {
    const h = await two();
    await h.click("fix the build");
    expect(h.resumed).toEqual(["s1"]);
    expect(h.shown()).toBe("s1");
  });

  it("a refused switch leaves the shown tab where it was", async () => {
    const h = await two();
    h.refuse = "a run is active; stop it first";
    await h.click("fix the build");
    expect(h.shown()).toBe("s2");
  });

  it("alt+number, next and previous act on the tabs by position", async () => {
    const h = await two();
    await h.m.actions.run(tabsGoto(1));
    expect(h.shown()).toBe("s1");
    await h.m.actions.run("tabs.next");
    expect(h.shown()).toBe("s2");
    await h.m.actions.run("tabs.next");
    expect(h.shown()).toBe("s1");
    await h.m.actions.run("tabs.previous");
    expect(h.shown()).toBe("s2");
    expect(await h.m.actions.run(tabsGoto(5))).toMatchObject({ ok: false });
  });

  it("the shipped chords reach those actions", () => {
    const keys = new Map(keyBindings(configWith({})).map((binding) => [binding.id, binding.keys]));
    expect(keys.get("tabs.goto.1")).toEqual(["alt+1"]);
    expect(keys.get("tabs.goto.9")).toEqual(["alt+9"]);
    expect(keys.get("tabs.next")).toEqual(["ctrl+tab"]);
    expect(keys.get("tabs.previous")).toEqual(["ctrl+shift+tab"]);
  });

  it("closing a tab keeps its session and moves to the neighbour when it was shown", async () => {
    const h = await two();
    await h.click("\u00D7", "primary", 1);
    expect(h.shown()).toBe("s1");
    expect(h.m.client.get().entities.sessions["s2"]).toBeDefined();
    await h.m.settle();
    expect(h.text()).not.toContain("write the docs");
  });

  it("middle-click closes a tab", async () => {
    const h = await two();
    h.open("s3", "Default", "third thing");
    await h.m.settle();
    await h.click("fix the build", "middle");
    await h.m.settle();
    expect(h.text()).not.toContain("fix the build");
    expect(h.text()).toContain("third thing");
    expect(h.shown()).toBe("s3");
  });

  it("the last tab refuses to close", async () => {
    const h = await mountTabs({ settings: { sessionTabs: { autoHide: false } } });
    t = h;
    h.open("s1", "Default", "only one");
    expect(await h.m.actions.run("tabs.close")).toMatchObject({ ok: false });
    await h.m.settle();
    expect(h.text()).toContain("only one");
  });

  it("a closing tab that cannot be left stays", async () => {
    const h = await two();
    h.refuse = "stop it first";
    expect(await h.m.actions.run("tabs.close")).toEqual({ ok: false, reason: "stop it first" });
    await h.m.settle();
    expect(h.text()).toContain("write the docs");
  });

  it("the plus button starts a new session in a new tab", async () => {
    const h = await two();
    await h.click("\u271a");
    expect(h.shown()).toBe("new-1");
    await h.m.settle();
    expect(h.text()).toContain("New session");
  });

  it("reorders with the move actions", async () => {
    const h = await two();
    await h.m.actions.run("tabs.moveLeft");
    await h.m.settle();
    const frame = h.text();
    expect(frame.indexOf("write the docs")).toBeLessThan(frame.indexOf("fix the build"));
  });
});

describe("the tab strip on a narrow window", () => {
  async function four(settings: Record<string, Record<string, unknown>> = {}) {
    const h = await mountTabs({ settings, columns: 40, rows: 40 });
    t = h;
    for (const [id, text] of [
      ["s1", "fix the build"],
      ["s2", "write the docs"],
      ["s3", "review the pull"],
      ["s4", "ship it"],
    ] as const)
      h.open(id, "Default", text);
    await h.m.settle();
    return h;
  }

  it("shows the shown tab in full with the count instead of squeezing every title", async () => {
    const h = await four();
    expect(h.text()).toContain("ship it");
    expect(h.text()).not.toContain("fix the build");
    expect(h.text()).toContain("4");
  });

  it("opens every tab in a sheet; choosing one switches", async () => {
    const h = await four();
    await h.click("ship it");
    await h.m.settle();
    for (const title of ["fix the build", "write the docs", "review the pull"])
      expect(h.text()).toContain(title);
    await h.click("write the docs");
    await h.m.settle();
    expect(h.shown()).toBe("s2");
    expect(h.text()).not.toContain("review the pull");
  });

  it("keeps the keys, and the breakpoint setting brings back the strip", async () => {
    const h = await four();
    await h.m.actions.run(tabsGoto(1));
    expect(h.shown()).toBe("s1");
    await h.m.view.unmount();
    const strip = await four({ sessionTabs: { collapseBelow: 0 } });
    expect(strip.text()).toContain("\u2039");
  });
});
