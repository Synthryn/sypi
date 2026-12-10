import { describe, expect, it, vi } from "vitest";
import { mountProfiles, testAdmin } from "./harness.tsx";

describe("runtime profile editor scrolling", () => {
  it("the list scrolls only when the selected row leaves it, not on every arrow key", async () => {
    const m = await mountProfiles();
    await m.actions.run("profile.pick");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Instructions");
    });
    m.config.set((c) => ({
      ...c,
      profileEditor: {
        ...c.profileEditor,
        rows: ["name", "instructions", "skills", "provider"],
        rowName: "Title of profile",
        visibleRows: 3,
      },
    }));
    await m.settle();
    await m.keys("{Tab}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(m.frame()).toContain("Model");
    expect(m.frame()).not.toContain("Title of profile");
    await m.keys("{ArrowUp}");
    expect(m.frame()).not.toContain("Title of profile");
    await m.keys("{ArrowUp}{ArrowUp}");
    expect(m.frame()).toContain("Title of profile");
    expect(m.frame()).not.toContain("Model");
  });
});

describe("profile editor opening", () => {
  it.each([
    [150, 44],
    [45, 60],
  ])("shows the top of the list with the first row selected at %ix%i", async (columns, rows) => {
    const m = await mountProfiles(testAdmin(), { columns, rows });
    await m.actions.run("profile.pick");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Instructions");
    });
    await m.keys("{Tab}");
    const lines = m.frame().split("\n");
    const first = lines.findIndex((line) => line.includes("Name"));
    expect(first).toBeGreaterThan(-1);
    expect(lines[first]).toMatch(/^[\s│]*◖?\s*\S\s+Name/u);
    expect(m.frame()).toContain("Compaction");
  });

  it.each([
    [150, 44],
    [45, 60],
  ])(
    "keeps the last row on screen when the selection reaches it at %ix%i",
    async (columns, rows) => {
      const m = await mountProfiles(testAdmin(), { columns, rows });
      await m.actions.run("profile.pick");
      await vi.waitFor(async () => {
        await m.settle();
        expect(m.frame()).toContain("Instructions");
      });
      await m.keys(`{Tab}${"{ArrowDown}".repeat(60)}`);
      const last = m
        .frame()
        .split("\n")
        .find((line) => line.includes("Portable copy"));
      expect(last).toMatch(/^[\s│]*◖?\s*\S\s+Portable copy/u);
    },
  );
});
