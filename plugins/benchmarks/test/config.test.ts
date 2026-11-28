import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("uses the defaults when nothing is set", () => {
    expect(configuration(null)).toBe(DEFAULTS);
    expect(configuration({})).toEqual(DEFAULTS);
  });

  it("takes valid values", () => {
    expect(
      configuration({
        thresholdPercent: 10,
        chartTheme: "light",
        command: " go test -bench=. ",
        hyperfine: ["sleep 1"],
        chart: false,
        path: ["/opt/bin"],
      }),
    ).toMatchObject({
      thresholdPercent: 10,
      chartTheme: "light",
      command: "go test -bench=.",
      hyperfine: ["sleep 1"],
      chart: false,
      path: ["/opt/bin"],
    });
  });

  it.each([
    [{ thresholdPercent: 0 }, "thresholdPercent"],
    [{ thresholdPercent: 2.5 }, "thresholdPercent"],
    [{ chartTheme: "blue" }, "chartTheme"],
    [{ chart: "yes" }, "chart"],
    [{ command: 5 }, "command"],
    [{ hyperfine: [""] }, "hyperfine"],
    [{ path: ["relative"] }, "path"],
    [{ unknownSetting: 1 }, "unknown"],
  ])("rejects %j", (input, word) => {
    expect(() => configuration(input)).toThrow(word);
  });
});
