import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("is off by default and refuses unknown or short values", () => {
  expect(configuration(null)).toEqual(DEFAULTS);
  expect(DEFAULTS.enabled).toBe(false);
  expect(configuration({ enabled: true, values: ["abcdef", "abcdef"] }).values).toEqual(["abcdef"]);
  expect(() => configuration({ nope: 1 })).toThrow(/unknown nope|Invalid secrets configuration/u);
  expect(() => configuration({ values: ["abc"] })).toThrow(/Invalid secrets configuration/u);
});

it("accepts named secrets and refuses bad names or short values", () => {
  expect(configuration({ environment: { API_KEY: "abcdefgh" } }).environment).toEqual({
    API_KEY: "abcdefgh",
  });
  expect(() => configuration({ environment: { "bad-name": "abcdefgh" } })).toThrow(/environment/u);
  expect(() => configuration({ environment: { API_KEY: "abc" } })).toThrow(/environment/u);
});
