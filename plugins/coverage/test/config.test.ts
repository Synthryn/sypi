import { expect, it } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";

it("no settings means the defaults; known settings override them", () => {
  expect(configuration(undefined)).toBe(DEFAULTS);
  expect(
    configuration({
      goodPercent: 90,
      sort: "path",
      command: ["pnpm", "test"],
      diffBase: "origin/dev",
    }),
  ).toMatchObject({
    goodPercent: 90,
    sort: "path",
    command: ["pnpm", "test"],
    diffBase: "origin/dev",
    warnPercent: 50,
  });
});

it.each([
  [{ surprise: 1 }, /unknown surprise/u],
  [{ panelFiles: 0 }, /panelFiles must be a whole number from 1 to 60/u],
  [{ panelFiles: 1.5 }, /whole number/u],
  [{ goodPercent: 40 }, /warnPercent must be below goodPercent/u],
  [{ sort: "size" }, /sort must be one of/u],
  [{ diff: "yes" }, /diff must be true or false/u],
  [{ command: ["-x"] }, /must start with a program/u],
  [{ command: "make" }, /command must be a list/u],
  [{ reports: ["/etc/passwd"] }, /inside the workspace/u],
  [{ reports: ["../x"] }, /inside the workspace/u],
  [{ path: ["bin"] }, /absolute folders/u],
  [{ passEnv: ["A-B"] }, /environment variable names/u],
  [{ diffBase: "--output=x" }, /diffBase must be auto or a git ref/u],
  [{ goodGlyph: "toolong" }, /goodGlyph must be one line/u],
  [{ barLabel: "a\nb" }, /barLabel must be one line/u],
  ["text", /expected an object/u],
])("refuses %j", (value, why) => {
  expect(() => configuration(value)).toThrow(why);
});
