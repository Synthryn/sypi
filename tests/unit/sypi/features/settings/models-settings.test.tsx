import { describe, expect, it } from "vitest";
import { mountSettings } from "./harness.tsx";

const FILE = `[models]
contextWindows = { "claude-x" = 1000000 }
disabledProviders = "openai, groq"
cacheRetention = "long"
[models.fallbackChains]
memory = [{ credential = "a", model = "b" }, { credential = "c", model = "d" }]
`;

const rowOf = async (id: string, columns: number) => {
  const m = await mountSettings({ global: FILE }, [], { columns, rows: 44 });
  await m.open(id);
  return m
    .frame()
    .split("\n")
    .filter((line) => line.includes("\u276F"))
    .join("\n");
};

describe("the model settings at 45 columns", () => {
  it.each([
    ["models.contextWindows", "Context windows", "claude-x 1M"],
    ["models.fallbackChains", "Role and model fallbacks", "memory 2"],
    ["models.disabledProviders", "Disabled providers", "openai, groq"],
    ["models.cacheRetention", "Prompt cache", "long"],
  ])("%s shows its whole label and a value a person can read", async (id, label, value) => {
    const row = await rowOf(id, 45);
    expect(row).toContain(label);
    expect(row).toContain(value);
    expect(row).not.toContain("\u2026");
  });

  it("shows a token budget that is not a round thousand exactly", async () => {
    const m = await mountSettings({ global: "[effort.budgets]\nhigh = 1500\nlow = 2000\n" }, [], {
      columns: 100,
      rows: 40,
    });
    await m.open("effort.budgets");
    expect(m.frame()).toContain("high 1500, low 2k");
  });

  it("says none, not an empty brace, for a table with nothing in it", async () => {
    const m = await mountSettings({}, [], { columns: 45, rows: 40 });
    await m.open("models.fallbackChains");
    expect(m.frame()).toMatch(/❯ Role and model fallbacks\s+▐none▌/u);
  });

  it("lists the memory and commit roles with the others", async () => {
    const m = await mountSettings({}, [], { columns: 45, rows: 200 });
    await m.open("modelRoles.commit");
    const frame = m.frame();
    for (const label of ["Fast", "Deep", "Plan", "Vision", "Subagents", "Memory", "Commit"])
      expect(frame).toMatch(new RegExp(`${label}\\s+▐?Same as default`, "u"));
  });
});
