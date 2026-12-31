import { afterEach, describe, expect, it } from "vitest";
import { fieldEdit } from "../../../../apps/sypi/src/ui/field-keys.ts";
import { ALT, mountEditors } from "./settings/editors-harness.tsx";
import { CTRL_S, mountSettings } from "./settings/harness.tsx";
import { CTRL, FakeLibrary, fixture, mountLibrary, unmountLibraries } from "./library/harness.tsx";

afterEach(unmountLibraries);

const key = (k: string, ...modifiers: string[]): boolean =>
  fieldEdit({ key: k, shortcutKey: k, modifiers });

// A terminal sends Cmd+Left, Cmd+Right and Cmd+Backspace as Ctrl+A, Ctrl+E and Ctrl+U: in a search
// field those are text edits, never a page's keys.
describe("line edits in a page's search field", () => {
  it("counts readline's line and word edits as the field's, and leaves the rest to pages", () => {
    for (const edit of ["a", "e", "k", "u", "w"]) expect(key(edit, "control")).toBe(true);
    expect(key("b", "alt")).toBe(true);
    expect(key("f", "alt")).toBe(true);
    expect(key("backspace", "alt")).toBe(true);
    expect(key("Backspace", "control")).toBe(true);
    expect(key("delete", "control")).toBe(true);
    // Page keys: other Ctrl letters, Alt+Shift chords, plain typing and plain deletes.
    expect(key("s", "control")).toBe(false);
    expect(key("b", "control")).toBe(false);
    expect(key("a", "alt", "shift")).toBe(false);
    expect(key("B", "alt")).toBe(false);
    expect(key("u", "ctrl")).toBe(true);
    expect(key("e", "control", "shift")).toBe(false);
    expect(key("e", "control", "alt")).toBe(false);
    expect(key("a")).toBe(false);
    expect(key("backspace")).toBe(false);
  });

  it("settings: Ctrl+U clears the search and keeps the staged change", async () => {
    const m = await mountSettings();
    await m.open("palette.maxResults");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("unsaved");
    await m.keys("zqx");
    expect(m.frame()).toContain("zqx");
    await m.keys(CTRL("u"));
    expect(m.frame()).not.toContain("zqx");
    // Saving still writes the change: a revert would have dropped it.
    await m.keys(CTRL_S);
    expect(m.config.get().palette.maxResults).toBe(16);
  });

  it("themes: Ctrl+E ends the search line and opens no studio", async () => {
    const m = await mountEditors();
    await m.open();
    await m.keys(ALT("t"));
    await m.keys("racula");
    await m.keys(CTRL("a"));
    await m.keys(CTRL("e"));
    await m.keys("x");
    expect(m.frame()).not.toContain("Theme studio");
    expect(m.frame()).toContain("raculax");
  });

  it("library: Ctrl+A and Ctrl+E move in the search, marking nothing and keeping the scope", async () => {
    const m = await mountLibrary(new FakeLibrary(fixture(30)));
    await m.open();
    await m.keys("02");
    await m.keys(CTRL("a"));
    await m.keys("0");
    await m.keys(CTRL("e"));
    await m.keys("1");
    expect(m.frame()).toContain("0021");
    expect(m.frame()).not.toContain("marked");
    expect(m.frame()).toContain("this profile");
  });
});

/** Clicks the first cell of `text` on screen: the summary line reads as one run, so no text query picks the chip out of it. */
async function click(
  frame: string,
  text: string,
  user: { pointer: (input: { row: number; column: number; action: "click" }) => Promise<void> },
): Promise<void> {
  const lines = frame.split("\n");
  const row = lines.findIndex((line) => line.includes(text));
  expect(row).toBeGreaterThanOrEqual(0);
  await user.pointer({ row, column: (lines[row] ?? "").indexOf(text), action: "click" });
}

describe("library pointer routes", () => {
  it("the scope chip switches between this profile's sessions and every profile's", async () => {
    const [a, b] = fixture(2);
    if (a === undefined || b === undefined) throw new Error("fixture");
    const m = await mountLibrary(new FakeLibrary([a, { ...b, profileId: "p2" }]));
    await m.open();
    expect(m.frame()).toContain("1 of 1");
    await click(m.frame(), "this profile", m.view.user);
    expect(m.frame()).toContain("2 of 2");
    await click(m.frame(), "all profiles", m.view.user);
    expect(m.frame()).toContain("1 of 1");
  });

  it("Mark all marks every listed session, then clears the marks", async () => {
    const m = await mountLibrary(new FakeLibrary(fixture(4)));
    await m.open();
    await m.view.user.press(m.view.getByRole("button", { name: /^More/u }));
    await m.view.user.press(m.view.getByRole("button", { name: "Mark all" }));
    expect(m.frame()).toMatch(/4\s+marked/u);
    await m.view.user.press(m.view.getByRole("button", { name: "Clear marks" }));
    expect(m.frame()).not.toContain("marked");
  });
});
