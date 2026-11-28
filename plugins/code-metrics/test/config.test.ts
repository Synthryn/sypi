import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("settings", () => {
  it("default when none are given and merge what is given", () => {
    expect(configuration(null)).toBe(DEFAULTS);
    expect(configuration({ churnDays: 30, languages: ["go", "go"] })).toMatchObject({
      churnDays: 30,
      languages: ["go"],
      warnAt: 10,
    });
  });
  it.each([
    [{ churnDays: 0 }, /churnDays must be a whole number/u],
    [{ warnAt: 30, dangerAt: 20 }, /lower than dangerAt/u],
    [{ languages: ["cobol"] }, /of ts, js/u],
    [{ include: [""] }, /globs/u],
    [{ okColor: "green" }, /colour/u],
    [{ complexity: "mean" }, /max or total/u],
    [{ chart: "pie" }, /hotspots or languages or complexity/u],
    [{ refactorLabel: "" }, /1 to 400 bytes/u],
    [{ nope: 1 }, /unknown nope/u],
    [[], /expected an object/u],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });
});
