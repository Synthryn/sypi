import { describe, expect, it } from "vitest";
import { GEM_SEAM_COLOR, gemLayout } from "./gem.ts";

describe("gem mark", () => {
  it("draws six facets inside the reserved cell box", () => {
    for (const rows of [1, 5, 12]) {
      const layout = gemLayout(rows);
      expect(layout.shapes).toHaveLength(6);
      expect(layout.rows).toBe(rows);
      for (const shape of layout.shapes) {
        const commands = shape.path as readonly (readonly [string, ...number[]])[];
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
    expect(gemLayout(5).shapes.every((shape) => shape.stroke === GEM_SEAM_COLOR)).toBe(true);
    expect(gemLayout(5, "#112233").shapes.every((shape) => shape.stroke === "#112233")).toBe(true);
  });
});
