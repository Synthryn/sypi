import { describe, expect, it } from "vitest";
import { layout } from "../src/treemap.ts";

describe("treemap layout", () => {
  const rect = { x: 10, y: 20, w: 400, h: 200 };
  const values = [50, 30, 10, 5, 3, 2];
  const spots = layout(values, rect);

  it("gives every value an area in proportion to it, inside the rectangle", () => {
    expect(spots).toHaveLength(values.length);
    spots.forEach((spot, at) => {
      expect((spot.w * spot.h) / (rect.w * rect.h)).toBeCloseTo((values[at] as number) / 100, 6);
      expect(spot.x).toBeGreaterThanOrEqual(rect.x - 1e-9);
      expect(spot.y).toBeGreaterThanOrEqual(rect.y - 1e-9);
      expect(spot.x + spot.w).toBeLessThanOrEqual(rect.x + rect.w + 1e-9);
      expect(spot.y + spot.h).toBeLessThanOrEqual(rect.y + rect.h + 1e-9);
    });
  });

  it("never overlaps two tiles and keeps them squarish", () => {
    for (const [i, a] of spots.entries())
      for (const b of spots.slice(i + 1))
        expect(
          Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 &&
            Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6,
        ).toBe(false);
    for (const spot of spots) expect(Math.max(spot.w / spot.h, spot.h / spot.w)).toBeLessThan(6);
  });

  it("returns nothing for no data or no room", () => {
    expect(layout([], rect)).toEqual([]);
    expect(layout([1], { ...rect, w: 0 })).toEqual([]);
  });
});
