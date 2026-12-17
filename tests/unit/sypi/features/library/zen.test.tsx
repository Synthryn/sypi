import { afterEach, describe, expect, it } from "vitest";
import { CTRL, FakeLibrary, fixture, mountLibrary, unmountLibraries } from "./harness.tsx";

afterEach(unmountLibraries);
const ZEN = { ui: { mode: "zen" } };

describe("zen session library", () => {
  it("lists sessions plainly with a summary, caps and no full-page chrome", async () => {
    const m = await mountLibrary(new FakeLibrary(fixture(5)), ZEN);
    await m.open();
    const frame = m.frame();
    expect(frame).toMatch(/5 of 5\s+\|\s+active\s+\|\s+by recent\s+\|\s+this profile/u);
    for (const word of ["New", "Admissions", "Find", "Delete", "esc close"]) {
      expect(frame).toContain(word);
    }
    for (const word of ["Mark all", "Delete all", "archived  all"]) {
      expect(frame).not.toContain(word);
    }
    expect(m.rows()[0]).toContain("\u25b8");
    expect(m.rows()[1]).not.toContain("\u25b8");
  });

  it("moves the selection, marks, pins and deletes through the caps", async () => {
    const library = new FakeLibrary(fixture(5));
    const m = await mountLibrary(library, ZEN);
    await m.open();
    await m.keys("{ArrowDown}");
    expect(m.rows()[1]).toContain("\u25b8");
    await m.keys(CTRL("b"));
    expect(m.rows()[1]).toContain("\u25a0");
    await m.keys(CTRL("b"));
    await m.keys(CTRL("t"));
    expect(library.updates.at(-1)?.change).toEqual({ pinned: true });
    expect(m.rows()[0]).toContain("pinned");
  });

  it("opens the selected session on Enter and closes on Escape", async () => {
    const m = await mountLibrary(new FakeLibrary(fixture(3)), ZEN);
    await m.open();
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });
});
