import { describe, expect, it } from "vitest";
import { CTRL_S, mountSettings, rowText } from "./harness.tsx";

const open = async () => {
  const m = await mountSettings({}, [], { columns: 150, rows: 44 });
  await m.open("layout.density");
  return m;
};
const saved = async (m: Awaited<ReturnType<typeof open>>): Promise<string> => {
  await m.keys(CTRL_S);
  return m.read("global");
};

describe("settings choice menu", () => {
  it("Enter opens a menu of the options without changing the value", async () => {
    const m = await open();
    await m.keys("{Enter}");
    expect(m.view.getByRole("menuitemradio", { name: "compact" })).toBeTruthy();
    expect(rowText(m.frame(), "Density")).not.toContain("unsaved");
  });

  it("arrows move in the open menu and Enter picks", async () => {
    const m = await open();
    await m.keys("{Enter}");
    // The default is the last option, so the menu wraps to the first on the way to "compact".
    await m.keys("{ArrowDown}{ArrowDown}");
    expect(rowText(m.frame(), "Density")).not.toContain("unsaved");
    expect(m.view.getByRole("menuitemradio", { name: "compact" })).toBeTruthy();
    await m.keys("{Enter}");
    expect(m.view.queryByRole("menuitemradio", { name: "compact" })).toBeNull();
    expect(rowText(m.frame(), "Density")).toContain("compact");
    expect(await saved(m)).toMatch(/density = "compact"/u);
  });

  it("Escape closes the menu, leaves the value, and keeps the page open", async () => {
    const m = await open();
    await m.keys("{Enter}{ArrowDown}{Escape}");
    expect(rowText(m.frame(), "Density")).not.toContain("unsaved");
    expect(m.frame()).toContain("Close  Esc");
    expect(await saved(m)).not.toContain("density");
  });

  it("a tap opens the menu and a tap on an option picks it", async () => {
    const m = await open();
    await m.view.user.press(m.view.getByRole("button", { name: "Density" }));
    await m.view.user.press(m.view.getByRole("menuitemradio", { name: "compact" }));
    expect(await saved(m)).toMatch(/density = "compact"/u);
  });

  it("the row's Up and Down move rows again after the menu closes", async () => {
    const m = await open();
    await m.keys("{Enter}{Escape}{ArrowDown}");
    expect(m.frame()).not.toContain("❯ Density");
  });

  it("the theme preview names each density", async () => {
    for (const [density, badge] of [
      ["comfortable", "Comfortable"],
      ["default", "Default"],
      ["compact", "Compact"],
    ] as const) {
      const global = `[layout]\ndensity = "${density}"\n`;
      const m = await mountSettings({ global }, [], { columns: 150, rows: 44 });
      await m.open("theme.id");
      expect(m.view.getByText(badge)).toBeTruthy();
    }
  });
});
