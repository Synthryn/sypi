import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

describe("the settings page on a narrow window", () => {
  it("steps through the tabs on one row instead of wrapping fifteen of them", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 30 });
    await m.open();
    const frame = m.frame();
    expect(frame).toMatch(/Appearance\s+1\/\d+/u);
    expect(frame).not.toContain("Extensions");
    expect(frame).not.toContain("Behaviour");
  });

  it("moves to the next tab from its button", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 30 });
    await m.open();
    await m.view.user.press(m.view.getByText("\u203a"));
    await m.settle();
    expect(m.frame()).toMatch(/2\/\d+/u);
  });

  it("lists every tab beside each other on a wide window", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 30 });
    await m.open();
    expect(m.frame()).toContain("Behaviour");
    expect(m.frame()).not.toMatch(/1\/\d+/u);
  });

  it("names the editors without their chords", async () => {
    const m = await mountSettings({}, [], { columns: 40, rows: 30 });
    await m.open();
    expect(m.frame()).toContain("Status line");
    expect(m.frame()).not.toMatch(/Status line \(/u);
  });
});
