import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("settings", () => {
  it("default when none are given and merge what is given", () => {
    expect(configuration(null)).toBe(DEFAULTS);
    expect(configuration({ depth: 4, languages: ["go", "go"] })).toMatchObject({
      depth: 4,
      languages: ["go"],
      maxDepth: 6,
    });
  });
  it.each([
    [{ depth: 0 }, /depth must be a whole number/u],
    [{ depth: 2, maxDepth: 1 }, /more than maxDepth/u],
    [{ languages: ["java"] }, /ts, py, go, rs/u],
    [{ include: [""] }, /globs/u],
    [{ focusColor: "red" }, /colour/u],
    [{ theme: "blue" }, /dark or light/u],
    [{ impactLabel: "" }, /1 to 400 bytes/u],
    [{ nope: 1 }, /unknown nope/u],
    [[], /expected an object/u],
  ])("refuses %j", (value, message) => {
    expect(() => configuration(value)).toThrow(message);
  });
});
