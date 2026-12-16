import { describe, expect, it } from "vitest";
import {
  fitSegments,
  PRESS_PAD,
  TOUCH_PRESS_PAD,
  type Placed,
} from "../../../../../apps/sypi/src/features/statusline/layout.ts";

const plain = (id: string, text: string): Placed => ({ id, text });
const pressed = (id: string, text: string): Placed => ({ id, text, action: "x" });

describe("fitSegments", () => {
  it("counts the button padding of a pressable segment, so the bar never wraps", () => {
    const groups = [[plain("a", "aaaa")], [], [pressed("b", "bbbb")]];
    // 4 + 4 text cells and a separator between the groups need 11 cells, plus the padding.
    expect(fitSegments(groups, ["a", "b"], " · ", 11 + PRESS_PAD - 1).flat()).toHaveLength(1);
    expect(fitSegments(groups, ["a", "b"], " · ", 11 + PRESS_PAD).flat()).toHaveLength(2);
  });

  it("counts the wider tap target of a phone's pressable segment", () => {
    const groups = [[plain("a", "aaaa")], [], [pressed("b", "bbbb")]];
    const fits = (pad: number, budget: number) =>
      fitSegments(groups, ["a", "b"], " · ", budget, false, pad).flat().length;
    expect(fits(PRESS_PAD, 11 + PRESS_PAD)).toBe(2);
    expect(fits(TOUCH_PRESS_PAD, 11 + PRESS_PAD)).toBe(1);
    expect(fits(TOUCH_PRESS_PAD, 11 + TOUCH_PRESS_PAD)).toBe(2);
  });
});
