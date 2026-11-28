import { expect, it } from "vitest";
import { configuration, DEFAULTS } from "../src/config.ts";

it("uses the defaults when nothing is set and keeps what is set", () => {
  expect(configuration(null)).toBe(DEFAULTS);
  expect(configuration({ rows: 5, scope: "head", laneColors: ["#ff0000"] })).toMatchObject({
    rows: 5,
    scope: "head",
    laneColors: ["#ff0000"],
    limit: DEFAULTS.limit,
  });
});

it.each([
  [{ rows: 0 }, "rows"],
  [{ rows: 33 }, "rows"],
  [{ limit: 1.5 }, "limit"],
  [{ image: "yes" }, "image"],
  [{ scope: "some" }, "scope"],
  [{ theme: "blue" }, "theme"],
  [{ laneColors: [] }, "laneColors"],
  [{ laneColors: ["red"] }, "laneColors"],
  [{ commitGlyph: "" }, "commitGlyph"],
  [{ commitGlyph: "123456789" }, "commitGlyph"],
  [{ explainLabel: "a\nb" }, "explainLabel"],
  [{ surprise: 1 }, "surprise"],
])("refuses %j", (value, name) => {
  expect(() => configuration(value)).toThrow(name);
});

it("refuses a value that is not an object", () => {
  expect(() => configuration([])).toThrow("expected an object");
});
