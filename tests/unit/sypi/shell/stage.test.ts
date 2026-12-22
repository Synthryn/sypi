import { describe, expect, it } from "vitest";
import type { Stage } from "../../../../apps/sypi/src/state/app-state.ts";
import { ease } from "../../../../apps/sypi/src/features/hero/easing.ts";
import { stageLayout } from "../../../../apps/sypi/src/shell/stage.ts";

const stage = (progress: number): Stage => ({
  progress,
  composerWidth: 80,
  belowShare: 40,
  below: true,
  artRows: 7,
});

describe("where the landing stands at a point of the motion", () => {
  it("starts with the composer centred and the artwork whole", () => {
    expect(stageLayout(stage(0), 160, 50)).toEqual({
      belowRows: 20,
      composerWidth: 80,
      artOpacity: 1,
      conversationOpacity: 0,
    });
  });

  it("ends with the composer docked at the window's width and the conversation whole", () => {
    expect(stageLayout(stage(1), 160, 50)).toEqual({
      belowRows: 0,
      composerWidth: 160,
      artOpacity: 0,
      conversationOpacity: 1,
    });
  });

  it("cross-fades: the artwork leaves before the conversation is whole, and they overlap", () => {
    const mid = stageLayout(stage(0.5), 160, 50);
    expect(mid.artOpacity).toBeGreaterThan(0);
    expect(mid.conversationOpacity).toBeGreaterThan(0);
    expect(mid.belowRows).toBe(10);
    expect(stageLayout(stage(0.7), 160, 50).artOpacity).toBe(0);
  });

  it("scales the space under the composer with the window and the setting", () => {
    expect(stageLayout(stage(0), 160, 30).belowRows).toBe(12);
    expect(stageLayout({ ...stage(0), belowShare: 10 }, 160, 30).belowRows).toBe(3);
  });
});

describe("easing", () => {
  it("runs from 0 to 1 on every curve", () => {
    for (const kind of ["even", "ease-in", "ease-out", "ease-in-out"] as const) {
      expect(ease(kind, 0)).toBe(0);
      expect(ease(kind, 1)).toBe(1);
      expect(ease(kind, 2)).toBe(1);
    }
  });

  it("bends each curve the way its name says", () => {
    expect(ease("ease-in", 0.5)).toBeLessThan(0.5);
    expect(ease("ease-out", 0.5)).toBeGreaterThan(0.5);
    expect(ease("ease-in-out", 0.5)).toBeCloseTo(0.5, 5);
    expect(ease("ease-in-out", 0.1)).toBeLessThan(0.1);
  });
});
