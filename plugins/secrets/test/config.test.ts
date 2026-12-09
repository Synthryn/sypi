import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("is off by default and refuses unknown or short values", () => {
  expect(configuration(null)).toEqual(DEFAULTS);
  expect(DEFAULTS.enabled).toBe(false);
  expect(configuration({ enabled: true, values: ["abcdef", "abcdef"] }).values).toEqual(["abcdef"]);
  expect(() => configuration({ nope: 1 })).toThrow(/unknown nope|Invalid secrets configuration/u);
  expect(() => configuration({ values: ["abc"] })).toThrow(/Invalid secrets configuration/u);
});
