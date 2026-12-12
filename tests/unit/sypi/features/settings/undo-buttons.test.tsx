import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

describe("settings Reset and Revert", () => {
  it("are disabled with nothing to undo and enabled once there is", async () => {
    const m = await mountSettings({}, [], { columns: 150, rows: 44 });
    await m.open("memory.confirmForget");
    const button = (name: string, disabled: boolean) =>
      m.view.queryByRole("button", { name, disabled });
    expect(button("Reset", true)).not.toBeNull();
    expect(button("Revert", true)).not.toBeNull();
    expect(button("Save", false)).not.toBeNull();

    await m.keys("{Enter}");
    expect(m.frame()).toContain("unsaved");
    expect(button("Reset", false)).not.toBeNull();
    expect(button("Revert", false)).not.toBeNull();

    await m.view.user.press(m.view.getByRole("button", { name: "Revert" }));
    expect(m.frame()).not.toContain("unsaved");
    expect(button("Reset", true)).not.toBeNull();
    expect(button("Revert", true)).not.toBeNull();
  });

  it("Reset stays available for a saved value of its own and undoes it", async () => {
    const m = await mountSettings({ global: "[memory]\nconfirmForget = false\n" }, [], {
      columns: 150,
      rows: 44,
    });
    await m.open("memory.confirmForget");
    expect(m.view.queryByRole("button", { name: "Revert", disabled: true })).not.toBeNull();
    await m.view.user.press(m.view.getByRole("button", { name: "Reset", disabled: false }));
    expect(m.frame()).toContain("unsaved");
    // Reset is staged: pressing it again would change nothing.
    expect(m.view.queryByRole("button", { name: "Reset", disabled: true })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Revert", disabled: false })).not.toBeNull();
  });
});
