import { describe, expect, it } from "vitest";
import { runRows } from "../../../../../apps/sypi/src/features/plugin-views/run-rows.ts";

describe("a run of buttons", () => {
  it("stays one row where it fits", () => {
    expect(runRows([10, 12, 14], 40, 1)).toEqual([3]);
  });

  it("splits into even rows, never a lone button beside a full row", () => {
    // 4 tabs of ~10 columns in 30: 2 + 2, not 3 + 1.
    expect(runRows([10, 12, 10, 9], 30, 1)).toEqual([2, 2]);
  });

  it("puts the extra button of an odd run on the first row", () => {
    expect(runRows([14, 14, 14], 30, 1)).toEqual([2, 1]);
  });

  it("falls back to one button per row when two never fit", () => {
    expect(runRows([30, 28], 30, 1)).toEqual([1, 1]);
  });

  it("does not split a single button, however wide", () => {
    expect(runRows([80], 30, 1)).toEqual([1]);
  });

  it("sizes a split row by its widest button, since its cells are equal", () => {
    // Back, Append, New subpage, Copy link, Open in browser on a phone: 3 + 2 by sum, but three
    // equal cells of 15 do not fit in 37, so the run takes 2 + 2 + 1.
    expect(runRows([8, 10, 15, 13, 20], 37, 1)).toEqual([2, 2, 1]);
  });
});
