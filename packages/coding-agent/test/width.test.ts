import { describe, expect, it } from "vitest";
import { clampLines, visibleWidth } from "../../../core/width.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[0m";

describe("clampLines", () => {
  it("returns lines already within width untouched", () => {
    expect(clampLines(["abc", "de"], 5)).toEqual(["abc", "de"]);
  });

  it("truncates an over-wide plain line to width with an ellipsis", () => {
    const [line] = clampLines(["abcdefghij"], 5);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(5);
    expect(line).toContain("…");
  });

  it("counts a wide character as two columns (the off-by-one crash class)", () => {
    // Each 漢 is width 2; three of them = 6 columns > 5. A CJK ideograph rather
    // than an emoji: same width-2 property, and the repo bans emoji outright.
    const [line] = clampLines(["漢漢漢"], 5);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(5);
  });

  it("never leaves an ANSI-coloured line wider than width", () => {
    const [line] = clampLines([`${RED}abcdefghij${RESET}`], 5);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(5);
  });

  it("treats a non-positive width as one column", () => {
    const [line] = clampLines(["abc"], 0);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(1);
  });
});
