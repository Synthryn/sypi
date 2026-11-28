import { expect, test } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

test("settings overlay the defaults", () => {
  const config = configuration({
    defaultStyle: "concise",
    previewLines: 3,
    hiddenStyles: ["pair"],
  });
  expect(config).toMatchObject({ defaultStyle: "concise", previewLines: 3, glyph: DEFAULTS.glyph });
  expect(config.hiddenStyles).toEqual(["pair"]);
});

test.each([
  [{ nope: 1 }, /unknown nope/u],
  [{ defaultStyle: "Not A Name" }, /style name/u],
  [{ previewLines: 0 }, /1 to 40/u],
  [{ hiddenStyles: ["ok", "bad name"] }, /style names/u],
  [{ statusSegment: "yes" }, /true or false/u],
])("refuses %j", (value, message) => {
  expect(() => configuration(value)).toThrow(message);
});
