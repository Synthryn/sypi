import { describe, expect, it } from "vitest";
import {
  clampScrollOffset,
  DEFAULT_SCROLL_BUDGET,
  followCursor,
  scrollRegion,
} from "../../../../core/tui/scroll.ts";
import type { LineBuilder } from "../../../../core/tui/layout.ts";

/** A builder emitting `n` numbered rows, ignoring width. */
function rows(n: number): LineBuilder {
  return () => Array.from({ length: n }, (_, i) => `row ${i}`);
}

describe("core/tui/scroll clampScrollOffset", () => {
  it("clamps below zero to the top", () => {
    expect(clampScrollOffset(-5, 100, 10)).toBe(0);
  });

  it("clamps past the last window to total - budget", () => {
    expect(clampScrollOffset(999, 100, 10)).toBe(90);
  });

  it("keeps an in-range offset and floors fractionals", () => {
    expect(clampScrollOffset(4, 100, 10)).toBe(4);
    expect(clampScrollOffset(4.9, 100, 10)).toBe(4);
  });

  it("collapses to zero when the content fits the budget", () => {
    expect(clampScrollOffset(3, 8, 10)).toBe(0);
  });

  it("treats a non-finite offset as the top", () => {
    expect(clampScrollOffset(Number.NaN, 100, 10)).toBe(0);
  });
});

describe("core/tui/scroll followCursor", () => {
  it("keeps an in-window cursor's offset untouched", () => {
    expect(followCursor(5, 7, 30, 4)).toBe(5);
  });

  it("pulls the window up when the cursor is above it", () => {
    expect(followCursor(10, 3, 30, 4)).toBe(3);
  });

  it("pulls the window down so the cursor is the last visible row", () => {
    expect(followCursor(0, 9, 30, 4)).toBe(6);
  });

  it("clamps the cursor and the resulting offset to the content", () => {
    expect(followCursor(0, 999, 30, 4)).toBe(26);
    expect(followCursor(0, -5, 30, 4)).toBe(0);
  });
});

describe("core/tui/scroll scrollRegion", () => {
  it("follows the cursor into the window when a cursor is given", () => {
    const out = scrollRegion(rows(30), { budget: 4, offset: 0, cursor: 9 })(40);
    expect(out).toEqual(["row 6", "row 7", "row 8", "row 9"]);
  });

  it("windows to the default budget (12) from the top", () => {
    const out = scrollRegion(rows(30))(40);
    expect(out).toHaveLength(DEFAULT_SCROLL_BUDGET);
    expect(out[0]).toBe("row 0");
    expect(out.at(-1)).toBe("row 11");
  });

  it("windows from a clamped offset", () => {
    const out = scrollRegion(rows(30), { offset: 5, budget: 3 })(40);
    expect(out).toEqual(["row 5", "row 6", "row 7"]);
  });

  it("clamps an over-scrolled offset to the last window", () => {
    const out = scrollRegion(rows(10), { offset: 999, budget: 4 })(40);
    expect(out).toEqual(["row 6", "row 7", "row 8", "row 9"]);
  });

  it("returns all rows untouched when the content fits", () => {
    const out = scrollRegion(rows(3), { budget: 12 })(40);
    expect(out).toEqual(["row 0", "row 1", "row 2"]);
  });

  it("draws a scrollbar thumb at the top on offset 0", () => {
    const out = scrollRegion(rows(30), { budget: 4, scrollbar: true })(10);
    // content width = 10 - 2; each line ends with a gap + bar glyph.
    expect(out).toHaveLength(4);
    expect(out.every((l) => l.length > 0)).toBe(true);
    expect(out[0]?.endsWith("█")).toBe(true);
    expect(out.at(-1)?.endsWith("░")).toBe(true);
  });

  it("moves the thumb down as the offset grows", () => {
    const top = scrollRegion(rows(30), { budget: 4, offset: 0, scrollbar: true })(10);
    const bottom = scrollRegion(rows(30), { budget: 4, offset: 26, scrollbar: true })(10);
    expect(top[0]?.endsWith("█")).toBe(true);
    expect(bottom.at(-1)?.endsWith("█")).toBe(true);
    expect(bottom[0]?.endsWith("░")).toBe(true);
  });

  it("keeps the scrollbar column blank when the content fits", () => {
    const out = scrollRegion(rows(3), { budget: 12, scrollbar: true })(10);
    expect(out.every((l) => l.endsWith(" "))).toBe(true);
    expect(out.some((l) => l.includes("█") || l.includes("░"))).toBe(false);
  });
});
