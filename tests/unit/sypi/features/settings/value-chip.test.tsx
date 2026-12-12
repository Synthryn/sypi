import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

describe("settings value chip", () => {
  it("does what Enter does on its row: a choice steps to the next one", async () => {
    const m = await mountSettings({}, [], { columns: 150, rows: 44 });
    await m.open("memory.showProvenance");
    expect(m.frame()).not.toContain("unsaved");
    await m.view.user.press(m.view.getByText("Relative"));
    expect(m.frame()).toContain("Absolute");
    expect(m.frame()).toContain("unsaved");
  });

  it("opens a number for editing where it is shown", async () => {
    const m = await mountSettings({ global: "[memory]\npreviewLines = 17\n" }, [], {
      columns: 150,
      rows: 44,
    });
    await m.open("memory.showProvenance");
    await m.view.user.press(m.view.getByText("17"));
    await m.keys("{Backspace}{Backspace}9{Enter}");
    expect(m.frame()).toContain("unsaved");
    expect(m.frame()).not.toContain("17");
  });
});
