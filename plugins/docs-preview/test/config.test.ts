import { describe, expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

describe("configuration", () => {
  it("takes the defaults for nothing and merges what is given", () => {
    expect(configuration(null)).toEqual(DEFAULTS);
    expect(configuration({ blocksShown: 3, bulletGlyph: "" }).bulletGlyph).toBe("");
  });

  it.each([
    [{ nope: 1 }, "unknown nope"],
    [{ blocksShown: 0 }, "blocksShown must be a whole number from 1 to 40"],
    [{ checkExternal: "yes" }, "checkExternal must be true or false"],
    [{ backLabel: "" }, "backLabel must be text"],
    [{ headingGlyphs: ["a"] }, "headingGlyphs needs one glyph for each of the 6 levels"],
    [{ docRoots: [] }, "docRoots needs at least one"],
    [
      {
        destinations: [
          { destinationId: "d", destinationRevision: "r", method: "GET", url: "ftp://x" },
        ],
      },
      "http(s) URL",
    ],
  ])("refuses %j", (given, why) => {
    expect(() => configuration(given)).toThrow(why);
  });
});
