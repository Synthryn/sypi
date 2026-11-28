import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("nothing set is the defaults; every setting is checked", () => {
  expect(configuration(undefined)).toBe(DEFAULTS);
  expect(configuration({ panelRows: 5, levels: ["error"] })).toMatchObject({
    panelRows: 5,
    levels: ["error"],
    contextLines: 3,
  });
  for (const bad of [
    { panelRows: 0 },
    { panelRows: 31 },
    { bufferLines: 5 },
    { levels: ["loud"] },
    { nope: 1 },
    { askTemplate: 4 },
    { errorGlyph: "a\nb" },
    { filters: [{ name: "x", pattern: "(", regex: true }] },
    { filters: [{ name: "", pattern: "x" }] },
    { filters: Array.from({ length: 9 }, (_, at) => ({ name: `n${at}`, pattern: "x" })) },
    { redactPatterns: ["("] },
    { redact: "yes" },
    { pollMs: 10 },
  ])
    expect(() => configuration(bad)).toThrow("Invalid log-tail configuration");
});
