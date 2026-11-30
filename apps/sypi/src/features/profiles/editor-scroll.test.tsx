import { describe, expect, it, vi } from "vitest";
import { mountProfiles } from "./harness.tsx";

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
