import { describe, expect, it } from "vitest";
import { mountModels, seededSource } from "./harness.tsx";

describe("the model picker's reasoning effort", () => {
  it("opens a menu of the efforts under the box and saves the one chosen", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    expect(m.frame()).toContain("Reasoning effort");
    await m.view.user.press(m.view.getByText("auto"));
    await m.settle();
    expect(m.effortWrites).toEqual([]);
    expect(m.view.getByRole("menuitemradio", { name: "default" })).toBeTruthy();
    expect(m.frame()).toContain("Choose model");
    await m.view.user.press(m.view.getByRole("menuitemradio", { name: "default" }));
    await m.settle();
    expect(m.effortWrites).toEqual(["default"]);
    expect(m.frame()).toContain("default");
  });

  it("closes the menu with Escape and saves nothing, keeping the picker open", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    await m.view.user.press(m.view.getByText("auto"));
    await m.settle();
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.effortWrites).toEqual([]);
    expect(m.view.queryByRole("menuitemradio", { name: "default" })).toBeNull();
    expect(m.frame()).toContain("Choose model");
  });
});
