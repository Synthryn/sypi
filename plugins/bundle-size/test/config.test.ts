import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("settings", () => {
  it("default when none are given and merge what is given", () => {
    expect(configuration(null)).toBe(DEFAULTS);
    expect(configuration({ budgetTotalKiB: 300, units: "decimal" })).toMatchObject({
      budgetTotalKiB: 300,
      units: "decimal",
      maxGrowthPercent: 5,
    });
  });
  it.each([
    [{ topModules: 0 }, /topModules must be a whole number/u],
    [{ brotliQuality: 12 }, /brotliQuality/u],
    [{ units: "bits" }, /binary or decimal/u],
    [{ statsFiles: ["/etc/passwd"] }, /workspace-relative/u],
    [{ ignoreExtensions: ["map"] }, /endings like \.map/u],
    [{ palette: ["#fff000"] }, /2 to 12/u],
    [{ regressionColor: "red" }, /colour/u],
    [{ askLabel: "" }, /1 to 400 bytes/u],
    [{ nope: 1 }, /unknown nope/u],
    [[], /expected an object/u],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });
});
