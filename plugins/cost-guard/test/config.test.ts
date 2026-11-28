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
    prices: [{ model: "gpt-*", input: "2.5", output: 10, cachedInput: "0.25" }],
  });
  expect(config.warnThresholds).toEqual([50, 90]);
  expect(config.prices[0]).toMatchObject({ model: "gpt-*", cachedInput: 0.25 });
});

it("fractional amounts are decimal text, because host JSON carries no fractions", () => {
  expect(configuration({ currencyRate: "0.92" }).currencyRate).toBe(0.92);
  expect(configuration({ currencyRate: 2 }).currencyRate).toBe(2);
  expect(configuration({ sessionLimit: "2.50", raiseAmount: "0.5" })).toMatchObject({
    sessionLimit: 2.5,
    raiseAmount: 0.5,
  });
  expect(configuration({ currencyRate: "0.92" })).not.toEqual(configuration({ currencyRate: "1" }));
});

it("refuses fractions sent as numbers and malformed or out-of-range decimal text", () => {
  expect(() => configuration({ currencyRate: 0.92 })).toThrow("currencyRate must be decimal text");
  expect(() => configuration({ currencyRate: "0,92" })).toThrow("currencyRate");
  expect(() => configuration({ currencyRate: "-1" })).toThrow("currencyRate");
  expect(() => configuration({ currencyRate: "0" })).toThrow("currencyRate");
  expect(() => configuration({ sessionLimit: "1e3" })).toThrow("sessionLimit");
  expect(() => configuration({ prices: [{ model: "a", input: 0.5, output: 1 }] })).toThrow(
    "a input",
  );
});
