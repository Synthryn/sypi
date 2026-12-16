import { expect, it } from "vitest";
import { hintRows } from "../../../../../apps/sypi/src/features/palette/hints.tsx";

const scopes = ["@commands", "@sessions", "@settings", "@profiles", "@messages"];

it("keeps the spotlight footer on one row while every scope word fits", () => {
  // "Narrow with" + five nine-cell words, one cell between each: 61 cells.
  expect(hintRows("Narrow with {scopes}", scopes, 61)).toBe(1);
});

it("wraps the last scope word to a second row instead of cutting it off", () => {
  expect(hintRows("Narrow with {scopes}", scopes, 60)).toBe(2);
  expect(hintRows("Narrow with {scopes}", scopes, 20)).toBe(4);
});

it("needs no row when there is nothing to hint", () => {
  expect(hintRows("", [], 40)).toBe(0);
});
