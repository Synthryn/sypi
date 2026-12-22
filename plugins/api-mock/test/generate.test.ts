import { describe, expect, it } from "vitest";
import { generate, random } from "../src/generate.ts";

const made = (schema: unknown) =>
  generate({ root: {}, rand: random(1), given: false, arrayItems: 1 }, schema) as number;

describe("generated values", () => {
  it("stays strictly inside narrow exclusive bounds", () => {
    for (const schema of [
      { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
      {
        type: "number",
        minimum: 0,
        exclusiveMinimum: true,
        maximum: 0.001,
        exclusiveMaximum: true,
      },
    ]) {
      expect(made(schema)).toBeGreaterThan(0);
      expect(made(schema)).toBeLessThan(1);
    }
    expect(made({ type: "number", maximum: -5 })).toBeLessThanOrEqual(-5);
    expect(made({ type: "integer", maximum: 5 })).toBeGreaterThanOrEqual(0);
    expect(made({ type: "integer", exclusiveMinimum: 0.5, maximum: 1 })).toBe(1);
  });

  it("keeps the properties written beside allOf", () => {
    const schema = {
      type: "object",
      properties: { id: { const: 7 } },
      allOf: [{ type: "object", properties: { name: { const: "a" } } }],
    };
    expect(made(schema)).toEqual({ id: 7, name: "a" });
  });
});
