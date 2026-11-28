import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("uses the defaults when nothing is set", () => {
    expect(configuration(null)).toBe(DEFAULTS);
    expect(configuration({})).toEqual(DEFAULTS);
  });

  it("takes valid values", () => {
    expect(
      configuration({ topFunctions: 5, flameTheme: "light", path: ["/opt/bin"], flame: false }),
    ).toMatchObject({
      topFunctions: 5,
      flameTheme: "light",
      path: ["/opt/bin"],
      flame: false,
    });
  });

  it.each([
    [{ topFunctions: 0 }, "topFunctions"],
    [{ topFunctions: 2.5 }, "topFunctions"],
    [{ flameTheme: "blue" }, "flameTheme"],
    [{ flame: "yes" }, "flame"],
    [{ path: ["relative"] }, "path"],
    [{ unknownSetting: 1 }, "unknown"],
  ])("rejects %j", (input, word) => {
    expect(() => configuration(input)).toThrow(word);
  });
});
