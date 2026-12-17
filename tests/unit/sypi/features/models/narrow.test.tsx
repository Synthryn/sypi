import { describe, expect, it } from "vitest";
import { GROQ_LARGE, mountModels, seededSource } from "./harness.tsx";

const open = async (columns: number) => {
  const m = await mountModels(seededSource(), {}, { columns, rows: 30 });
  await m.actions.run("model.pick");
  await m.settle();
  return m.frame().split("\n");
};

describe("the model picker on a narrow window", () => {
  it("puts the details under the name instead of a column that squeezes it", async () => {
    const lines = await open(40);
    const name = lines.findIndex((line) => line.includes(GROQ_LARGE.name));
    expect(name).toBeGreaterThan(-1);
    expect(lines[name]).not.toContain("128k context");
    expect(lines[name + 1]).toContain("128k context");
  });

  it("keeps them in a column beside it on a wide window", async () => {
    const lines = await open(120);
    expect(lines.find((line) => line.includes(GROQ_LARGE.name))).toContain("128k context");
  });
});
