import { describe, expect, it, vi } from "vitest";
import { openPage } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

describe("profile editor rows on a phone", () => {
  it("gives a row's value the room its label does not need", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 40, rows: 60 });
    await m.actions.run("profile.pick");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Compact at");
    });
    const rows = m.frame().split("\n");
    // The label column is at most 55% of the window, in columns: a value is not cut to "next-req…" and
    // rows that differ in a few last letters keep them.
    expect(rows.find((row) => row.includes("Compact at"))).toMatch(/next-request/u);
    expect(rows.find((row) => row.includes("Summary prompt"))).toMatch(/Create a \w+/u);
    expect(rows.some((row) => row.includes("Read .cursor/rules"))).toBe(true);
  });
});

// Non-blank lines between the profile list and the Use button: the rule rows, and a notice when shown.
const listed = (frame: string): string[] => {
  const lines = frame.split("\n");
  const from = lines.findIndex((line) => line.includes("Alpha")) + 1;
  const to = lines.findIndex((line) => /\bUse\b/u.test(line));
  return lines.slice(from, to).filter((line) => line.trim() !== "");
};

describe("profile editor list height", () => {
  it("gives the notice its row out of the list on a phone", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 45, rows: 60 });
    await openPage(m);
    const before = listed(m.frame()).length;
    await m.keys("x");
    const after = listed(m.frame());
    expect(after.some((line) => line.includes("Dropped the unsaved"))).toBe(true);
    expect(after.length).toBe(before);
  });
});

describe("profile editor action buttons on a phone", () => {
  it("shows every default action label whole", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 45, rows: 60 });
    await openPage(m);
    const frame = m.frame();
    for (const label of [
      "New profile",
      "Copy",
      "Import file",
      "Portable export preview",
      "Find other tools",
      "Delete",
      "Discard edits",
    ]) {
      expect(frame).toContain(label);
    }
  });
});
