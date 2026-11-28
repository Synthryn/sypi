import { describe, expect, it } from "vitest";
import { compare, ops, percent, time } from "../src/compare.ts";

describe("compare", () => {
  it("is slower beyond the threshold, faster below minus it and the same between", () => {
    const base = [1, 2, 3, 4].map((n) => ({ name: `b${n}`, meanNs: 1000 }));
    const now = [1060, 940, 1049, 1000].map((meanNs, at) => ({ name: `b${at + 1}`, meanNs }));
    const rows = compare(now, base, 5);
    expect(Object.fromEntries(rows.map((row) => [row.name, row.status]))).toEqual({
      b1: "slower",
      b2: "faster",
      b3: "same",
      b4: "same",
    });
    expect(compare(now, base, 10).map((row) => row.status)).not.toContain("slower");
  });

  it("puts regressions first, the worst first, and keeps new and removed ones", () => {
    const rows = compare(
      [
        { name: "a", meanNs: 110 },
        { name: "b", meanNs: 200 },
        { name: "n", meanNs: 1 },
      ],
      [
        { name: "a", meanNs: 100 },
        { name: "b", meanNs: 100 },
        { name: "gone", meanNs: 1 },
      ],
      5,
    );
    expect(rows.map((row) => [row.name, row.status])).toEqual([
      ["b", "slower"],
      ["a", "slower"],
      ["n", "new"],
      ["gone", "removed"],
    ]);
  });
});

describe("formatting", () => {
  it("gives three significant digits in the unit that fits", () => {
    expect(time(0.5)).toBe("0.50 ns");
    expect(time(12345)).toBe("12.3 µs");
    expect(time(1.5e6)).toBe("1.50 ms");
    expect(time(2.5e9)).toBe("2.50 s");
    expect(ops(1000)).toBe("1.00M");
    expect(ops(2e9)).toBe("0.50");
    expect(percent(12.34)).toBe("+12.3%");
    expect(percent(-4.5)).toBe("-4.5%");
  });
});
