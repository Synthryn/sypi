import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("is the defaults when unset, and a partial object keeps the rest", () => {
    expect(configuration(null)).toBe(DEFAULTS);
    expect(configuration({ rowsShown: 5 })).toEqual({ ...DEFAULTS, rowsShown: 5 });
  });

  it.each([
    [{ nope: 1 }, /unknown nope/u],
    [{ rowsShown: 2 }, /rowsShown must be a whole number from 3 to 50/u],
    [{ view: "all" }, /view must be one of/u],
    [{ checkExtra: "yes" }, /checkExtra must be true or false/u],
    [{ barLabel: "" }, /barLabel must be text/u],
    [{ patterns: ["("] }, /not a valid regular expression/u],
    [{ functions: [""] }, /list of up to 64 short strings/u],
    [{ statusWarnBelow: 40, statusDangerBelow: 60 }, /must not exceed/u],
    ["x", /expected an object/u],
  ])("refuses %j", (value, why) => expect(() => configuration(value)).toThrow(why));

  it("allows an empty copyPrefix", () =>
    expect(configuration({ copyPrefix: "" }).copyPrefix).toBe(""));
});
