import { describe, expect, it } from "vitest";
import { revealAt } from "../../../../apps/sypi/src/ui/reveal.ts";
import { cellsLeft } from "../../../../apps/sypi/src/features/toasts/countdown.ts";

describe("reveal states", () => {
  it("is fully drawn when open at rest and absent when closed at rest", () => {
    expect(revealAt(true, 1)).toEqual({ mounted: true, limit: undefined });
    expect(revealAt(false, 0)).toEqual({ mounted: false, limit: undefined });
  });

  it("starts an opening at the smallest height, not at full size", () => {
    expect(revealAt(true, 0)).toEqual({ mounted: true, limit: 1 });
  });

  it("limits the height while moving, and stays drawn while closing", () => {
    expect(revealAt(true, 0.5).limit).toBeGreaterThan(0);
    expect(revealAt(true, 0.5).limit).toBeLessThan(revealAt(true, 0.9).limit ?? 0);
    expect(revealAt(false, 0.5).mounted).toBe(true);
  });
});

describe("toast countdown", () => {
  it("is full at the start, empties linearly, and never goes out of range", () => {
    expect(cellsLeft(0, 4000, 40)).toBe(40);
    expect(cellsLeft(2000, 4000, 40)).toBe(20);
    expect(cellsLeft(4000, 4000, 40)).toBe(0);
    expect(cellsLeft(9000, 4000, 40)).toBe(0);
    expect(cellsLeft(-5, 4000, 40)).toBe(40);
    expect(cellsLeft(1, 0, 40)).toBe(0);
  });
});
