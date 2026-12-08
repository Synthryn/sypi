import { describe, expect, it } from "vitest";
import { wheelWindow } from "../../../../../apps/sypi/src/features/profiles/editor-window.ts";

/** Steps delivered back to back, each seeing the selection the previous step produced. */
const burst = (count: number, shown: number, row: number, steps: number) => {
  let state = { top: 0, row };
  for (let i = 0; i < steps; i += 1) state = wheelWindow(count, shown, state.top, state.row, 1);
  return state;
};

describe("profile editor wheel window", () => {
  it("a burst scrolls to the end of the list and stops there", () => {
    expect(burst(43, 25, 0, 60)).toEqual({ top: 18, row: 18 });
  });

  it("keeps a selection that stays on screen and moves one the window leaves behind", () => {
    expect(burst(43, 25, 10, 5)).toEqual({ top: 5, row: 10 });
    expect(burst(43, 25, 10, 12)).toEqual({ top: 12, row: 12 });
  });

  it("scrolls up and clamps at the first row", () => {
    expect(wheelWindow(43, 25, 3, 20, -9)).toEqual({ top: 0, row: 20 });
  });
});
