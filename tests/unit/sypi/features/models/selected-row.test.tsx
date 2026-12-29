import { expect, it } from "vitest";
import { mountModels, seededSource } from "./harness.tsx";

it.each([
  [100, 40],
  [120, 36],
])("lines a two-line model row up with the search field (%ix%i)", async (columns, rows) => {
  const m = await mountModels(seededSource(), { models: { pickerWidth: 72 } }, { columns, rows });
  await m.actions.run("model.pick");
  await m.settle();
  const lines = m.frame().split("\n");
  const field = lines.find((line) => /│ ╭/u.test(line)) ?? "";
  const name = lines.findIndex((line) => line.includes("│  Groq Large"));
  const column = lines[name]?.indexOf("Groq Large") ?? -1;
  // One column of padding inside the highlight: the fill begins where the field does.
  expect(column).toBe(field.indexOf("╭", field.indexOf("│")) + 1);
  // Name, details, one row of air, the next entry.
  expect(lines[name + 1]).toContain("current");
  expect(lines[name + 2]).toMatch(/│ +│/u);
  expect(lines[name + 3]).toContain("Groq Small");
});
