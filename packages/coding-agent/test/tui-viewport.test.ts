import { describe, expect, it } from "vitest";
import {
  boundedBodyRows,
  COMPACT_BODY_ROW_BOUNDS,
  contentRows,
  contentWidth,
  normalizeTerminalDimensions,
  responsiveViewportMode,
} from "../src/core/tui/viewport.ts";

describe("TUI viewport geometry", () => {
  it("normalizes dimensions with explicit defaults", () => {
    const defaults = { columns: 80, rows: 24 };

    expect(normalizeTerminalDimensions({}, defaults)).toEqual(defaults);
    expect(
      normalizeTerminalDimensions(
        { columns: Number.NaN, rows: Number.POSITIVE_INFINITY },
        defaults,
      ),
    ).toEqual(defaults);
    expect(normalizeTerminalDimensions({ columns: -10, rows: 0 }, defaults)).toEqual(defaults);
    expect(normalizeTerminalDimensions({ columns: 120.9, rows: 40.8 }, defaults)).toEqual({
      columns: 120,
      rows: 40,
    });
    expect(normalizeTerminalDimensions({}, { columns: -1, rows: Number.NaN })).toEqual({
      columns: 0,
      rows: 0,
    });
  });

  it("keeps tiny terminals safe without hiding their dimensions", () => {
    const viewport = normalizeTerminalDimensions(
      { columns: 1, rows: 1 },
      { columns: 80, rows: 24 },
    );

    expect(viewport).toEqual({ columns: 1, rows: 1 });
    expect(contentWidth(viewport.columns, 6)).toBe(0);
    expect(contentRows(viewport.rows, 5)).toBe(0);
    expect(responsiveViewportMode(viewport.columns)).toEqual({
      kind: "too-small",
      columns: 1,
      usable: false,
      stacked: true,
    });
    expect(boundedBodyRows(viewport.rows, 5, COMPACT_BODY_ROW_BOUNDS)).toBe(3);
  });

  it("uses the shared safety and narrow breakpoints", () => {
    expect(responsiveViewportMode(19).kind).toBe("too-small");
    expect(responsiveViewportMode(20).kind).toBe("stacked");
    expect(responsiveViewportMode(59).kind).toBe("stacked");
    expect(responsiveViewportMode(60).kind).toBe("split");
  });

  it.each([
    { columns: 80, rows: 24, width: 74, height: 19, budget: 12 },
    { columns: 120, rows: 40, width: 114, height: 35, budget: 12 },
    { columns: 200, rows: 60, width: 194, height: 55, budget: 12 },
  ])(
    "validates the $columns x $rows reference viewport",
    ({ columns, rows, width, height, budget }) => {
      expect(responsiveViewportMode(columns).kind).toBe("split");
      expect(contentWidth(columns, 6)).toBe(width);
      expect(contentRows(rows, 5)).toBe(height);
      expect(boundedBodyRows(rows, 5, COMPACT_BODY_ROW_BOUNDS)).toBe(budget);
    },
  );

  it("subtracts chrome with saturating integer dimensions", () => {
    expect(contentWidth(10, 3)).toBe(7);
    expect(contentWidth(3, 10)).toBe(0);
    expect(contentWidth(10.9, 2.9)).toBe(8);
    expect(contentWidth(10, -2)).toBe(10);
    expect(contentRows(8, 3)).toBe(5);
    expect(contentRows(3, 8)).toBe(0);
    expect(contentRows(Number.NaN, 2)).toBe(0);
  });

  it("clamps compact body rows to the shared 3 through 12 range", () => {
    expect(boundedBodyRows(6, 5, COMPACT_BODY_ROW_BOUNDS)).toBe(3);
    expect(boundedBodyRows(14, 5, COMPACT_BODY_ROW_BOUNDS)).toBe(9);
    expect(boundedBodyRows(40, 5, COMPACT_BODY_ROW_BOUNDS)).toBe(12);
    expect(boundedBodyRows(400, 5, COMPACT_BODY_ROW_BOUNDS)).toBe(12);
  });

  it("normalizes custom row bounds without producing negative budgets", () => {
    expect(boundedBodyRows(10, 2, { minimum: 1, maximum: 4 })).toBe(4);
    expect(boundedBodyRows(10, 2, { minimum: 5, maximum: 2 })).toBe(5);
    expect(boundedBodyRows(-10, 2, { minimum: -3, maximum: -1 })).toBe(0);
  });
});
