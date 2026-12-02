import { describe, expect, it } from "vitest";
import { ALPHA_ONE, GROQ_LARGE, GROQ_SMALL, mountModels, seededSource } from "./harness.tsx";

const SMALL_ROLE = {
  credential: "credential-groq",
  model: "ref-groq-small",
  label: "Groq Small",
};

describe("model cycling", () => {
  it("switches to the next model, wraps round and says which", async () => {
    const source = seededSource();
    const m = await mountModels(source, { models: { confirmDestination: false } });
    expect(await m.actions.run("model.cycle")).toMatchObject({
      ok: true,
      message: "Model: Groq Small",
    });
    expect(source.selected.at(-1)?.entry.key).toBe(GROQ_SMALL.key);
    await m.actions.run("model.cycle");
    expect(source.selected.at(-1)?.entry.key).toBe(ALPHA_ONE.key);
    expect(m.app.get().runtime?.model).toBe("alpha-one");
  });

  it("goes backwards from the first model to the last", async () => {
    const source = seededSource();
    const m = await mountModels(source, { models: { confirmDestination: false } });
    await m.actions.run("model.cycleBack");
    expect(source.selected.at(-1)?.entry.key).toBe(ALPHA_ONE.key);
  });

  it("cycles only through the favourites when some are set, unless told not to", async () => {
    const settings = { models: { confirmDestination: false, favourites: "alpha-one,groq-large" } };
    const source = seededSource();
    const m = await mountModels(source, settings);
    await m.actions.run("model.cycle");
    expect(source.selected.at(-1)?.entry.key).toBe(ALPHA_ONE.key);
    const all = seededSource();
    const n = await mountModels(all, { models: { ...settings.models, cycleFavourites: false } });
    await n.actions.run("model.cycle");
    expect(all.selected.at(-1)?.entry.key).toBe(GROQ_SMALL.key);
  });

  it("asks before sending the history to another account", async () => {
    const source = seededSource();
    const m = await mountModels(source, { models: { favourites: "alpha-one,groq-large" } });
    await m.actions.run("model.cycle");
    await m.settle();
    expect(m.frame()).toContain("History goes to another account");
    expect(source.selected).toHaveLength(0);
  });
});

describe("model picker roles and recents", () => {
  it("lists the roles with their model, and choosing one picks that role's model", async () => {
    const m = await mountModels(seededSource(), { modelRoles: { fast: SMALL_ROLE } });
    await m.actions.run("model.pick");
    await m.settle();
    await m.keys("role");
    expect(m.frame()).toContain("Fast: Groq Small");
    expect(m.frame()).toContain("Plan: Same as default");
    await m.keys("{Backspace}{Backspace}{Backspace}{Backspace}");
    await m.keys("plan{Enter}");
    expect(m.frame()).toContain("Model for Plan");
  });

  it("marks the model a role is bound to", async () => {
    const m = await mountModels(seededSource(), { modelRoles: { fast: SMALL_ROLE } });
    await m.actions.run("model.pick");
    await m.settle();
    expect(m.frame()).toMatch(/Groq Small[^\n]*for Fast/u);
    expect(m.frame()).not.toMatch(/Groq Large[^\n]*for Fast/u);
  });

  it("keeps the recent models between runs and lists them first", async () => {
    const source = seededSource();
    const m = await mountModels(source, { models: { confirmDestination: false } });
    await m.actions.run("model.pick");
    await m.settle();
    await m.keys("small{Enter}");
    expect(m.saved.at(-1)).toEqual([GROQ_SMALL.key]);
    const again = await mountModels(seededSource(), { models: { recent: ALPHA_ONE.key } });
    await again.actions.run("model.pick");
    await again.settle();
    const frame = again.frame();
    expect(frame).toContain("Recent");
    expect(frame.indexOf("Recent")).toBeLessThan(frame.indexOf(GROQ_LARGE.name));
  });
});

describe("model picker role flow", () => {
  it("starts the role's list with an empty search", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    await m.keys("fast{Enter}");
    expect(m.frame()).toContain("Model for Fast");
    expect(m.frame()).toContain("Groq Small");
    await m.keys("role");
    expect(m.frame()).not.toContain("Plan: Same as default");
  });
});
