import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("an absent configuration is the defaults and unknown or out-of-range settings are refused", () => {
  expect(configuration(undefined)).toBe(DEFAULTS);
  expect(configuration({ sessionLimit: 3 }).sessionLimit).toBe(3);
  expect(() => configuration({ sessionLimits: 3 })).toThrow("unknown sessionLimits");
  expect(() => configuration({ sessionLimit: -1 })).toThrow("sessionLimit");
  expect(() => configuration({ barWidth: 2 })).toThrow("barWidth");
  expect(() => configuration({ hardStop: "yes" })).toThrow("hardStop");
  expect(() => configuration({ warnThresholds: [100] })).toThrow("warnThresholds");
  expect(() => configuration({ prices: [{ model: "a", input: -1, output: 1 }] })).toThrow("input");
  expect(() => configuration({ prices: [{ model: "a", input: 1, output: 1, extra: 1 }] })).toThrow(
    "extra",
  );
});

it("thresholds are sorted and de-duplicated; prices parse", () => {
  const config = configuration({
    warnThresholds: [90, 50, 90],
    prices: [{ model: "gpt-*", input: 2.5, output: 10, cachedInput: 0.25 }],
  });
  expect(config.warnThresholds).toEqual([50, 90]);
  expect(config.prices[0]).toMatchObject({ model: "gpt-*", cachedInput: 0.25 });
});
