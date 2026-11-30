import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("an absent configuration is the defaults and every setting is checked", () => {
  expect(configuration(null)).toBe(DEFAULTS);
  expect(configuration({ retainDays: 30, theme: "light", modelsShown: 4 })).toMatchObject({
    retainDays: 30,
    theme: "light",
    modelsShown: 4,
  });
  for (const bad of [
    { retainDays: 3 },
    { retainDays: 1000 },
    { retainDays: 1.5 },
    { theme: "blue" },
    { enabled: "yes" },
    { imageWidth: 100 },
    { unknown: 1 },
  ])
    expect(() => configuration(bad)).toThrow(/Invalid usage-insights configuration/u);
});

it("the export folder stays inside the workspace", () => {
  expect(configuration({ exportFolder: "reports/usage" })).toMatchObject({
    exportFolder: "reports/usage",
  });
  for (const bad of ["/etc", "../out", "a/../b", "a//b", "", "a\\b", "x\u0000y"])
    expect(() => configuration({ exportFolder: bad })).toThrow(/exportFolder/u);
});

it("fractional prices are decimal text, as host JSON has no fractions", () => {
  expect(
    configuration({ prices: [{ model: "m*", input: "2.5", output: 10, cachedInput: "0.25" }] })
      .prices,
  ).toEqual([{ model: "m*", input: 2.5, output: 10, cachedInput: 0.25 }]);
  expect(() => configuration({ prices: [{ model: "m", input: 2.5, output: 1 }] })).toThrow(
    /decimal text/u,
  );
  expect(() => configuration({ prices: [{ model: "m", input: 1, output: 1, extra: 1 }] })).toThrow(
    /unknown price/u,
  );
});
