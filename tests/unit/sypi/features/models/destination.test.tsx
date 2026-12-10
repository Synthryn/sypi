import { describe, expect, it } from "vitest";
import { ALPHA_ONE, GROQ_SMALL, mountModels, seededSource } from "./harness.tsx";

const open = async (settings = {}) => {
  const source = seededSource();
  const m = await mountModels(source, settings);
  await m.actions.run("model.pick");
  await m.settle();
  return { source, m };
};

describe("model switch to another account", () => {
  it("discloses where the history goes and switches nothing until confirmed", async () => {
    const { source, m } = await open();
    await m.keys("alpha{Enter}");
    expect(m.frame()).toContain("History goes to another account");
    const flat = m.frame().replace(/[\s▐▌│]+/gu, " ");
    expect(flat).toContain(
      "sent to Alpha / default / Alpha One instead of Groq / default / Groq Large",
    );
    expect(source.selected).toHaveLength(0);
    await m.press(/Send history there/u);
    expect(source.selected[0]?.entry.key).toBe(ALPHA_ONE.key);
    expect(m.app.get().runtime?.model).toBe("alpha-one");
  });

  it("returns to the list without switching when the change is refused", async () => {
    const { source, m } = await open();
    await m.keys("alpha{Enter}");
    await m.press(/Keep current model/u);
    expect(source.selected).toHaveLength(0);
    expect(m.frame()).toContain("Search models and providers");
    expect(m.app.get().runtime?.model).toBe("groq-large");
  });

  it("stays silent for another model of the same account", async () => {
    const { source, m } = await open();
    await m.keys("small{Enter}");
    expect(m.frame()).not.toContain("another account");
    expect(source.selected[0]?.entry.key).toBe(GROQ_SMALL.key);
  });

  it("asks nothing when the setting is off", async () => {
    const { source, m } = await open({ models: { confirmDestination: false } });
    await m.keys("alpha{Enter}");
    expect(source.selected[0]?.entry.key).toBe(ALPHA_ONE.key);
  });

  it("words the question and the destinations from settings", async () => {
    const { m } = await open({
      models: {
        destinationTitle: "Heads up",
        destinationNotice: "{from} => {to}",
        destinationName: "{provider}:{model}",
        destinationConfirm: "Go ahead",
      },
    });
    await m.keys("alpha{Enter}");
    expect(m.frame()).toContain("Heads up");
    expect(m.frame()).toContain("Groq:Groq Large => Alpha:Alpha One");
    expect(m.frame()).toContain("Go ahead");
  });

  it("asks the reasoning level after the confirmation for a model that takes one", async () => {
    const { source, m } = await open();
    await m.keys("alpha{Enter}");
    await m.press(/Send history there/u);
    await m.actions.run("model.pick");
    await m.settle();
    await m.keys("large{Enter}");
    await m.press(/Send history there/u);
    expect(m.frame()).toContain("Choose a level");
    expect(source.selected).toHaveLength(1);
  });
});
