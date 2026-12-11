import { describe, expect, it } from "vitest";
import { mountModels, seededSource } from "./harness.tsx";

const openRole = async (settings = {}) => {
  const source = seededSource();
  const m = await mountModels(source, settings);
  await m.actions.run("model.role.pick", "fast");
  await m.settle();
  return { m, source };
};

describe("model role picker", () => {
  it("binds the chosen model to the role through its references and leaves the session's model alone", async () => {
    const { m, source } = await openRole();
    expect(m.frame()).toContain("Model for Fast");
    await m.keys("small{Enter}");
    expect(m.bound).toEqual([
      [
        "fast",
        { credential: "credential-groq", model: "ref-groq-small", label: "Groq Small", effort: "" },
      ],
    ]);
    expect(source.selected).toEqual([]);
    expect(m.frame()).not.toContain("Model for Fast");
  });

  it("words its title by the setting", async () => {
    const { m } = await openRole({ modelRoles: { pickerTitle: "Brain for {role}" } });
    expect(m.frame()).toContain("Brain for Fast");
  });

  it("refuses a role it does not know", async () => {
    const m = await mountModels(seededSource());
    expect(await m.actions.run("model.role.pick", "turbo")).toMatchObject({ ok: false });
  });
});

describe("model role list", () => {
  it("offers every role the runtime knows, memory and commit included", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    await m.keys("role");
    for (const label of ["Fast", "Deep", "Plan", "Vision", "Subagents", "Memory", "Commit"])
      expect(m.frame()).toContain(`${label}:`);
  });

  it("binds the memory role like any other", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.role.pick", "memory");
    await m.settle();
    expect(m.frame()).toContain("Model for Memory");
    await m.keys("small{Enter}");
    expect(m.bound[0]?.[0]).toBe("memory");
  });
});
