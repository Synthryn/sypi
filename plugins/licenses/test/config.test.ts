import { expect, it } from "vitest";
import { DEFAULTS, configuration, safeRelative } from "../src/config.ts";

it("no settings means the defaults", () => {
  expect(configuration(undefined)).toBe(DEFAULTS);
  expect(configuration({ limit: 10 }).limit).toBe(10);
  expect(configuration({ limit: 10 }).panelRows).toBe(DEFAULTS.panelRows);
});

it.each([
  [{ limit: 0 }, "limit must be a whole number from 1 to 200"],
  [{ limit: 1.5 }, "limit must be a whole number"],
  [{ panelRows: 31 }, "panelRows must be a whole number from 1 to 30"],
  [{ enabled: "yes" }, "enabled must be true or false"],
  [{ copyleftAction: "ignore" }, "copyleftAction must be one of warn, deny, allow"],
  [{ unknownAction: 1 }, "unknownAction must be one of"],
  [{ ecosystems: ["npm", "ruby"] }, "ecosystems must be one of"],
  [{ allow: "MIT" }, "allow must be a list"],
  [{ deny: [""] }, "deny must be a list"],
  [{ csvFile: "../out.csv" }, "csvFile must be a path inside the workspace"],
  [{ noticesFile: "/etc/passwd" }, "noticesFile must be a path inside the workspace"],
  [{ okGlyph: "12345" }, "okGlyph must be one line of up to 4 characters"],
  [{ cargoHome: "relative" }, "cargoHome must be an absolute folder"],
  [{ exportPartBytes: 30000 }, "exportPartBytes must be a whole number from 2000 to 22000"],
  [{ surprise: true }, "unknown surprise"],
  [[], "expected an object"],
])("refuses %j", (value, why) => {
  expect(() => configuration(value)).toThrow(why);
});

it("only paths inside the workspace are file names", () => {
  expect(safeRelative("THIRD_PARTY_NOTICES.md")).toBe(true);
  expect(safeRelative("docs/legal/notices.md")).toBe(true);
  for (const bad of ["", "/abs", "a/../b", "./a", "a//b", "a b", "a\\b", "x".repeat(121)])
    expect(safeRelative(bad)).toBe(false);
});
