import { describe, expect, it } from "vitest";
import { CTRL_R, mountSettings } from "./harness.tsx";

describe("settings toolbar Save (N) and Revert, and the Reset key", () => {
  it("shows Revert and Save (1) in the top toolbar when dirty and clears them on Revert", async () => {
    const m = await mountSettings({}, [], { columns: 150, rows: 44 });
    await m.open("memory.confirmForget");
    const button = (name: string | RegExp, disabled?: boolean) =>
      m.view.queryByRole("button", disabled === undefined ? { name } : { name, disabled });
    expect(button("Revert")).toBeNull();
    expect(button(/^Save \(\d+\)$/u)).toBeNull();

    await m.keys("{Enter}");
    expect(m.frame()).toContain("unsaved");
    expect(button("Revert", false)).not.toBeNull();
    expect(button("Save (1)", false)).not.toBeNull();

    await m.view.user.press(m.view.getByRole("button", { name: "Revert" }));
    expect(m.frame()).not.toContain("unsaved");
    expect(button("Revert")).toBeNull();
    expect(button(/^Save \(\d+\)$/u)).toBeNull();
  });

  it("the Reset key stages a saved value's default and offers Save (1)", async () => {
    const m = await mountSettings({ global: "[memory]\nconfirmForget = false\n" }, [], {
      columns: 150,
      rows: 44,
    });
    await m.open("memory.confirmForget");
    expect(m.view.queryByRole("button", { name: "Revert" })).toBeNull();
    await m.keys(CTRL_R);
    expect(m.frame()).toContain("unsaved");
    expect(m.view.queryByRole("button", { name: "Revert", disabled: false })).not.toBeNull();
    expect(m.view.queryByRole("button", { name: "Save (1)", disabled: false })).not.toBeNull();
  });
});
