import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import type { LineBuilder } from "../src/core/tui/component.ts";
import {
  clampScrollOffset,
  DEFAULT_SCROLL_BUDGET,
  followCursor,
  scrollRegion,
} from "../src/core/tui/scroll.ts";

function rows(count: number): LineBuilder {
  return () => Array.from({ length: count }, (_, index) => `row ${index}`);
}

describe("scroll offset", () => {
  it("clamps below zero to the top", () => {
    expect(clampScrollOffset(-5, 100, 10)).toBe(0);
  });

  it("clamps past the last window", () => {
    expect(clampScrollOffset(999, 100, 10)).toBe(90);
  });

  it("floors an in-range fractional offset", () => {
    expect(clampScrollOffset(4.9, 100, 10)).toBe(4);
  });

  it("collapses to zero when content fits", () => {
    expect(clampScrollOffset(3, 8, 10)).toBe(0);
  });

  it("treats a non-finite offset as the top", () => {
    expect(clampScrollOffset(Number.NaN, 100, 10)).toBe(0);
  });
});

describe("cursor following", () => {
  it("keeps an in-window offset untouched", () => {
    expect(followCursor(5, 7, 30, 4)).toBe(5);
  });

  it("pulls the window up for a cursor above it", () => {
    expect(followCursor(10, 3, 30, 4)).toBe(3);
  });

  it("pulls the window down for a cursor below it", () => {
    expect(followCursor(0, 9, 30, 4)).toBe(6);
  });

  it("clamps the cursor to content", () => {
    expect(followCursor(0, 999, 30, 4)).toBe(26);
    expect(followCursor(0, -5, 30, 4)).toBe(0);
  });
});

describe("scroll region", () => {
  it("follows the cursor into the window", () => {
    expect(scrollRegion(rows(30), { budget: 4, offset: 0, cursor: 9 })(40)).toEqual([
      "row 6",
      "row 7",
      "row 8",
      "row 9",
    ]);
  });

  it("uses the terminal-derived default budget", () => {
    const output = scrollRegion(rows(30))(40);
    expect(output).toHaveLength(DEFAULT_SCROLL_BUDGET);
    expect(output[0]).toBe("row 0");
  });

  it("windows from a clamped offset", () => {
    expect(scrollRegion(rows(30), { offset: 5, budget: 3 })(40)).toEqual([
      "row 5",
      "row 6",
      "row 7",
    ]);
    expect(scrollRegion(rows(10), { offset: 999, budget: 4 })(40)).toEqual([
      "row 6",
      "row 7",
      "row 8",
      "row 9",
    ]);
  });

  it("returns content unchanged when it fits", () => {
    expect(scrollRegion(rows(3), { budget: 12 })(40)).toEqual(["row 0", "row 1", "row 2"]);
  });

  it("positions the scrollbar thumb from top to bottom", () => {
    const top = scrollRegion(rows(30), { budget: 4, offset: 0, scrollbar: true })(10);
    const bottom = scrollRegion(rows(30), { budget: 4, offset: 26, scrollbar: true })(10);
    expect(top[0]?.endsWith("█")).toBe(true);
    expect(top.at(-1)?.endsWith("░")).toBe(true);
    expect(bottom[0]?.endsWith("░")).toBe(true);
    expect(bottom.at(-1)?.endsWith("█")).toBe(true);
  });

  it("leaves the scrollbar blank when content fits", () => {
    const output = scrollRegion(rows(3), { budget: 12, scrollbar: true })(10);
    expect(output.every((line) => line.endsWith(" "))).toBe(true);
    expect(output.some((line) => line.includes("█") || line.includes("░"))).toBe(false);
  });

  it.each([20, 40, 80])("fits long content at %i columns", (width) => {
    const long = "a long terminal line and then some more text";
    const output = scrollRegion(() => Array.from({ length: 30 }, () => long), {
      budget: 5,
      scrollbar: true,
    })(width);
    expect(output.every((line) => visibleWidth(line) <= width)).toBe(true);
  });

  it.each([0, 1, 2, 8, 19])("survives a hostile %i-column viewport", (width) => {
    expect(() =>
      scrollRegion(() => ["a long terminal line and then some more text"], { scrollbar: true })(
        width,
      ),
    ).not.toThrow();
  });
});
