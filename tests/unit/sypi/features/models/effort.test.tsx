import { describe, expect, it } from "vitest";
import { mountModels, seededSource } from "./harness.tsx";

describe("the model picker's reasoning effort", () => {
  it("shows the effort models start with and saves the next one when pressed", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    expect(m.frame()).toContain("Reasoning effort");
    expect(m.frame()).toContain("auto");
    await m.view.user.press(m.view.getByText("auto"));
    await m.settle();
    expect(m.effortWrites).toEqual(["default"]);
    expect(m.frame()).toContain("default");
  });
});
