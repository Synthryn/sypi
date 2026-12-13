import { afterEach, describe, expect, it } from "vitest";
import {
  ALT_SHIFT,
  CTRL,
  FakeLibrary,
  fixture,
  mountLibrary,
  unmountLibraries,
} from "./harness.tsx";

afterEach(unmountLibraries);

describe("library bulk selection", () => {
  it("marks several sessions and pins them all in one go", async () => {
    const library = new FakeLibrary(fixture(5));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("b"));
    await m.keys("{ArrowDown}");
    await m.keys(CTRL("b"));
    expect(m.rows()[0]).toContain("[x]");
    expect(m.rows()[1]).toContain("[x]");
    expect(m.rows()[2]).toContain("[ ]");
    expect(m.frame()).toMatch(/2\s+marked/u);
    await m.keys(CTRL("t"));
    expect(library.updates).toEqual([
      { id: "s005", change: { pinned: true } },
      { id: "s004", change: { pinned: true } },
    ]);
    expect(m.rows()[0]).toContain("pinned");
    expect(m.rows()[1]).toContain("pinned");
    expect(m.rows()[2]).not.toContain("pinned");
    expect(m.frame()).not.toContain("marked");
  });

  it("reports the partial outcome and leaves only the refused session marked for the rest", async () => {
    const library = new FakeLibrary(fixture(5));
    library.refuse.set("s004", "the session changed elsewhere");
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(ALT_SHIFT("a"));
    await m.keys(CTRL("d"));
    expect(library.updates.map((update) => update.id)).toEqual([
      "s005",
      "s004",
      "s003",
      "s002",
      "s001",
    ]);
    expect(m.frame()).toContain("4 updated, 1 failed");
    expect(m.frame()).toContain("Session 004: the session changed elsewhere");
    const marked = m.rows().filter((row) => row.includes("[x]"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("Session 004");
    expect(m.frame()).toContain("1 of 1");
    // Retrying changes only what is left: the four archived sessions are not touched again.
    library.refuse.clear();
    library.updates.length = 0;
    await m.keys(CTRL("d"));
    expect(library.updates.map((update) => update.id)).toEqual(["s004"]);
    expect(m.frame()).toContain("0 of 0");
    expect(m.frame()).not.toContain("marked");
  });

  it("names every marked session the same", async () => {
    const library = new FakeLibrary(fixture(4));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("b"));
    await m.keys("{ArrowDown}");
    await m.keys(CTRL("b"));
    await m.keys(CTRL("r"));
    await m.keys("Batch{Enter}");
    expect(library.updates).toEqual([
      { id: "s004", change: { title: "Batch" } },
      { id: "s003", change: { title: "Batch" } },
    ]);
    expect(
      m
        .frame()
        .split("\n")
        .filter((line) => line.includes("Batch")),
    ).toHaveLength(2);
  });

  it("marks only what the search lists and drops marks that fall out of it", async () => {
    const m = await mountLibrary(new FakeLibrary(fixture(300)));
    await m.open();
    await m.keys(ALT_SHIFT("a"));
    expect(m.frame()).toMatch(/300\s+marked/u);
    await m.keys("042");
    expect(m.frame()).toMatch(/1\s+marked/u);
    await m.keys(ALT_SHIFT("a"));
    expect(m.frame()).not.toContain("marked");
  });

  it("does not carry on with a change after the library closed", async () => {
    const library = new FakeLibrary(fixture(4));
    let release!: () => void;
    library.gate = new Promise((resolve) => {
      release = resolve;
    });
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(ALT_SHIFT("a"));
    await m.keys(CTRL("t"));
    await m.keys("{Escape}");
    release();
    await m.settle();
    await m.open();
    expect(library.updates).toHaveLength(1);
    expect(m.frame()).not.toContain("marked");
    expect(m.frame()).not.toContain("updated");
  });

  it("follows the key, mark and result settings", async () => {
    const library = new FakeLibrary(fixture(3));
    library.refuse.set("s002", "no");
    const m = await mountLibrary(library, {
      library: {
        keyMark: "ctrl+g",
        marked: "YES",
        unmarked: "NO",
        bulkResult: "{done}/{failed}",
        bulkFailure: "<{title}>",
      },
    });
    await m.open();
    await m.keys(CTRL("g"));
    expect(m.rows()[0]).toContain("YES");
    expect(m.rows()[1]).toContain("NO");
    await m.keys("{ArrowDown}");
    await m.keys(CTRL("g"));
    await m.keys(CTRL("d"));
    expect(m.frame()).toContain("1/1  <Session 002>");
  });
});
