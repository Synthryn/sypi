import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

describe("settings value chip", () => {
  it("opens its menu where it is shown, and a tap on an option picks it", async () => {
    const m = await mountSettings({}, [], { columns: 150, rows: 44 });
    await m.open("memory.whenFormat");
    expect(m.frame()).not.toContain("unsaved");
    await m.view.user.press(m.view.getByText("relative"));
    expect(m.frame()).toContain("absolute");
    expect(m.frame()).not.toContain("unsaved");
    // The pointer arrives first, as a mouse does: the newer SyTUI may move the page a row when it does.
    await m.view.user.hover(m.view.getByRole("menuitemradio", { name: "absolute" }));
    await m.settle();
    await m.view.user.press(m.view.getByRole("menuitemradio", { name: "absolute" }));
    await m.settle();
    expect(m.frame()).toContain("unsaved");
  });

  it("Escape closes the menu and leaves the value as it was", async () => {
    const m = await mountSettings({}, [], { columns: 150, rows: 44 });
    await m.open("memory.whenFormat");
    await m.keys("{Enter}{ArrowDown}{Escape}");
    expect(m.view.queryByRole("menuitemradio", { name: "absolute" })).toBeNull();
    expect(m.frame()).not.toContain("unsaved");
    expect(m.frame()).toContain("relative");
  });

  it("opens a number for editing where it is shown", async () => {
    const m = await mountSettings({ global: "[memory]\npreviewLines = 17\n" }, [], {
      columns: 150,
      rows: 44,
    });
    await m.open("memory.previewLines");
    await m.view.user.press(m.view.getByText("17"));
    await m.keys("{Backspace}{Backspace}9{Enter}");
    expect(m.frame()).toContain("unsaved");
    expect(m.frame()).not.toContain("17");
  });
});
