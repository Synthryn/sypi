import { describe, expect, it } from "vitest";
import {
  addTab,
  decodeTabs,
  moveTab,
  neighbour,
  tabTitle,
  visibleRange,
  type Tab,
} from "./model.ts";

const tab = (id: string, title = "", label = ""): Tab => ({ id, title, label });
const ids = (tabs: readonly Tab[]): string[] => tabs.map((item) => item.id);

describe("visibleRange", () => {
  const widths = [10, 10, 10, 10, 10];

  it("shows everything, without arrows, when it fits", () => {
    expect(visibleRange(widths, 54, 3, 0)).toEqual({ first: 0, last: 4, overflow: false });
  });

  it("slides the window just far enough to show the active tab", () => {
    // 30 cells less two arrows leave room for two 10-cell tabs and a gap.
    const range = visibleRange(widths, 28, 0, 4);
    expect(range).toEqual({ first: 3, last: 4, overflow: true });
    expect(visibleRange(widths, 28, 3, 1)).toMatchObject({ first: 1, last: 2 });
  });

  it("lets an arrow scroll away from the active tab when it is not followed", () => {
    expect(visibleRange(widths, 28, 2, -1)).toMatchObject({ first: 2, last: 3 });
  });

  it("always shows at least one tab, however narrow", () => {
    expect(visibleRange(widths, 3, 0, 0)).toEqual({ first: 0, last: 0, overflow: true });
  });
});

describe("tab list", () => {
  it("adding past the cap drops the oldest tab nobody is using", () => {
    const tabs = [tab("a"), tab("b"), tab("c")];
    const next = addTab(tabs, tab("d"), 3, (id) => id === "a");
    expect(ids(next)).toEqual(["a", "c", "d"]);
  });

  it("keeps every tab when all are in use", () => {
    expect(ids(addTab([tab("a"), tab("b")], tab("c"), 2, () => true))).toEqual(["a", "b", "c"]);
  });

  it("moves a tab and stops at the ends", () => {
    const tabs = [tab("a"), tab("b"), tab("c")];
    expect(ids(moveTab(tabs, "b", 1))).toEqual(["a", "c", "b"]);
    expect(moveTab(tabs, "c", 1)).toBe(tabs);
    expect(ids(moveTab(tabs, "c", -5))).toEqual(["c", "a", "b"]);
  });

  it("steps through tabs, wrapping round", () => {
    const tabs = [tab("a"), tab("b"), tab("c")];
    expect(neighbour(tabs, "c", 1)?.id).toBe("a");
    expect(neighbour(tabs, "a", -1)?.id).toBe("c");
    expect(neighbour(tabs, undefined, 1)?.id).toBe("a");
  });
});

describe("tabTitle", () => {
  const both = tab("a", "fix the build", "Default");
  it("follows the setting and falls back to the other name", () => {
    expect(tabTitle(both, "message", "New", 40)).toBe("fix the build");
    expect(tabTitle(both, "session", "New", 40)).toBe("Default");
    expect(tabTitle(tab("a", "", "Default"), "message", "New", 40)).toBe("Default");
    expect(tabTitle(tab("a"), "message", "New", 40)).toBe("New");
  });

  it("cuts a long title to the limit with an ellipsis", () => {
    expect(tabTitle(both, "message", "New", 8)).toBe("fix the\u2026");
  });
});

describe("decodeTabs", () => {
  it("reads what was written and drops what cannot be a tab", () => {
    const text = JSON.stringify({
      tabs: [
        { id: "a", title: "one", label: "L" },
        { id: "a", title: "dup" },
        { id: "split:b" },
        { id: "c#1" },
        { id: 7 },
        "nope",
        { id: "d" },
      ],
    });
    expect(decodeTabs(text, 10)).toEqual([
      { id: "a", title: "one", label: "L" },
      { id: "d", title: "", label: "" },
    ]);
  });

  it("holds to the cap and reads garbage as no tabs", () => {
    const text = JSON.stringify({ tabs: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    expect(ids(decodeTabs(text, 2))).toEqual(["a", "b"]);
    expect(decodeTabs("{oops", 5)).toEqual([]);
    expect(decodeTabs(undefined, 5)).toEqual([]);
    expect(decodeTabs('{"tabs":3}', 5)).toEqual([]);
  });
});
