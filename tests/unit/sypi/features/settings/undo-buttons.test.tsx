import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

describe("settings toolbar Save (N), Revert and Reset", () => {
  it("shows Revert and Save (1) in the top toolbar when dirty and clears them on Revert", async () => {
    const m = await mountSettings({}, [], { columns: 150, rows: 44 });
    await m.open("memory.confirmForget");
    const button = (name: string | RegExp, disabled?: boolean) =>
      m.view.queryByRole("button", disabled === undefined ? { name } : { name, disabled });
    expect(button("Reset", true)).not.toBeNull();
    expect(button("Revert")).toBeNull();
    expect(button(/^Save \(\d+\)$/u)).toBeNull();

    await m.keys("{Enter}");
    expect(m.frame()).toContain("unsaved");
    expect(button("Reset", false)).not.toBeNull();
    expect(button("Revert", false)).not.toBeNull();
    expect(button("Save (1)", false)).not.toBeNull();

    await m.view.user.press(m.view.getByRole("button", { name: "Revert" }));
    expect(m.frame()).not.toContain("unsaved");
    expect(button("Reset", true)).not.toBeNull();
    expect(button("Revert")).toBeNull();
    expect(button(/^Save \(\d+\)$/u)).toBeNull();
  });

  it("Reset stays available for a saved value of its own and stages Save (1)", async () => {
    const m = await mountSettings({ global: "[memory]\nconfirmForget = false\n" }, [], {
      columns: 150,
      rows: 44,
    });
    await m.open("memory.confirmForget");
    expect(m.view.queryByRole("button", { name: "Revert" })).toBeNull();
    await m.view.user.press(m.view.getByRole("button", { name: "Reset", disabled: false }));
    expect(m.frame()).toContain("unsaved");
    // Reset is staged: pressing it again would change nothing, while top toolbar offers Save (1) and Revert.
    expect(m.view.queryByRole("button", { name: "Reset", disabled: true })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Revert", disabled: false })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Save (1)", disabled: false })).not.toBeNull();
  });
});
