import { describe, expect, it } from "vitest";
import { GEM_SEAM_COLOR, gemLayout } from "../../../../apps/sypi/src/theme/gem.ts";

describe("gem mark", () => {
  it("draws six facets inside the reserved cell box", () => {
    for (const rows of [1, 5, 12]) {
      const layout = gemLayout(rows);
      expect(layout.shapes).toHaveLength(6);
      expect(layout.rows).toBe(rows);
      for (const shape of layout.shapes) {
        const commands = shape.path as readonly (readonly [string, ...number[]])[];
        expect(commands.length).toBeGreaterThan(2);
        for (const [letter, x = 0, y = 0] of commands) {
          if (letter === "Z") continue;
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(layout.columns * 8);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(rows * 16);
        }
      }
    }
  });

  it("strokes the seams in the brand colour unless the user chooses another", () => {
    expect(gemLayout(5).shapes.map((shape) => shape.stroke)).toEqual(Array(6).fill(GEM_SEAM_COLOR));
    expect(gemLayout(5, "#112233").shapes.map((shape) => shape.stroke)).toEqual(
      Array(6).fill("#112233"),
    );
  });

  it("draws an outline as unfilled facets whose whole stroke stays inside the box", () => {
    for (const rows of [1, 2, 8]) {
      const layout = gemLayout(rows, undefined, rows, "#d8dee9");
      expect(layout.shapes.map((shape) => [shape.fill, shape.stroke])).toEqual(
        Array.from({ length: 6 }, () => [undefined, "#d8dee9"]),
      );
      const half = (layout.shapes[0]?.strokeWidth ?? 0) / 2;
      expect(half).toBeGreaterThan(0);
      for (const shape of layout.shapes) {
        // A facet is a move and at least two more points.
        expect(shape.path.length).toBeGreaterThanOrEqual(3);
        for (const [letter, x = 0, y = 0] of shape.path as readonly (readonly [
          string,
          ...number[],
        ])[]) {
          if (letter === "Z") continue;
          expect(x - half).toBeGreaterThanOrEqual(0);
          expect(x + half).toBeLessThanOrEqual(layout.columns * 8 + 1e-9);
          expect(y - half).toBeGreaterThanOrEqual(-1e-9);
          expect(y + half).toBeLessThanOrEqual(rows * 16 + 1e-9);
        }
      }
    }
  });

  it("centres a smaller mark in a taller box to the pixel", () => {
    const layout = gemLayout(2, undefined, 3);
    expect(layout.rows).toBe(3);
    const ys = layout.shapes.flatMap((shape) =>
      (shape.path as readonly (readonly [string, ...number[]])[]).flatMap(([letter, , y = 0]) =>
        letter === "Z" ? [] : [y],
      ),
    );
    // Eight pixels of the sixteen in a row free above the mark, and as many below.
    expect(Math.min(...ys)).toBeCloseTo(8);
    expect(Math.max(...ys)).toBeCloseTo(3 * 16 - 8);
  });
});
