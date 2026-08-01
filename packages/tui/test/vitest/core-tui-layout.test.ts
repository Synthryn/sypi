import { describe, expect, it } from "vitest";
import type { Column, LineBuilder } from "../../../../core/tui/index.ts";
import { box, hstack, padTo, vstack } from "../../../../core/tui/index.ts";
import { visibleWidth } from "../../../../core/width.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";

describe("core/tui/layout padTo", () => {
  it("pads to the column width and yields pure padding from empty", () => {
    expect(padTo("ab", 5)).toBe("ab   ");
    expect(padTo("", 3)).toBe("   ");
  });

  it("returns over-wide or exact text unchanged (pads, never truncates)", () => {
    expect(padTo("abcdef", 4)).toBe("abcdef");
    expect(padTo("abc", 3)).toBe("abc");
  });

  it("measures visible columns, ignoring ANSI and counting wide glyphs as two", () => {
    expect(padTo(`${RED}ab${RESET}`, 4)).toBe(`${RED}ab${RESET}  `);
    expect(padTo("漢", 4)).toBe("漢  ");
  });
});

/** A builder returning fixed lines while recording the widths it was given. */
function recorder(lines: string[]): { build: LineBuilder; widths: number[] } {
  const widths: number[] = [];
  const build: LineBuilder = (width) => {
    widths.push(width);
    return lines;
  };
  return { build, widths };
}

const lines =
  (...content: string[]): LineBuilder =>
  () =>
    content;

describe("core/tui vstack", () => {
  it("concatenates children top to bottom at the full width", () => {
    const a = recorder(["a1", "a2"]);
    const b = recorder(["b1"]);
    expect(vstack([a.build, b.build])(40)).toEqual(["a1", "a2", "b1"]);
    expect(a.widths).toEqual([40]);
    expect(b.widths).toEqual([40]);
  });

  it("renders nothing for no children", () => {
    expect(vstack([])(40)).toEqual([]);
  });
});

describe("core/tui box", () => {
  it("indents by left padding and narrows the child by left+right", () => {
    const child = recorder(["ab"]);
    expect(box(child.build, { padding: { left: 2, right: 3 } })(20)).toEqual(["  ab"]);
    expect(child.widths).toEqual([15]);
  });

  it("adds top/bottom blank rows", () => {
    const out = box(lines("x"), { padding: { top: 1, bottom: 2 } })(20);
    expect(out).toEqual(["", "x", "", ""]);
  });

  it("aligns right to exactly the width with no trailing pad", () => {
    expect(box(lines("ab"), { align: "right" })(10)).toEqual([`${" ".repeat(8)}ab`]);
  });

  it("aligns center with floor rounding on the leading side", () => {
    expect(box(lines("abc"), { align: "center" })(10)).toEqual(["   abc"]);
  });

  it("ignores ANSI escapes when computing alignment", () => {
    const out = box(lines(`${RED}ab${RESET}`), { align: "right" })(6);
    expect(out).toEqual([`    ${RED}ab${RESET}`]);
  });

  it("centers wide glyphs by columns, not code units", () => {
    expect(box(lines("漢漢"), { align: "center" })(8)).toEqual(["  漢漢"]);
  });

  it("truncates an over-wide child line to the inner width with an ellipsis", () => {
    const [out] = box(lines("x".repeat(50)), { padding: { left: 2, right: 2 } })(20);
    expect(out).toContain("…");
    expect(visibleWidth(out ?? "")).toBeLessThanOrEqual(20);
  });

  it("keeps at least one inner column when padding exceeds the width", () => {
    const child = recorder(["abcdef"]);
    const [out] = box(child.build, { padding: { left: 10, right: 10 } })(12);
    expect(child.widths).toEqual([1]);
    expect(visibleWidth(out ?? "")).toBe(11);
  });
});

describe("core/tui hstack geometry", () => {
  it("gives fixed columns their size and grow the remainder (default gap 1)", () => {
    const a = recorder(["aa"]);
    const b = recorder(["bb"]);
    hstack([
      { child: a.build, size: 5 },
      { child: b.build, size: "grow" },
    ])(20);
    expect(a.widths).toEqual([5]);
    expect(b.widths).toEqual([14]);
  });

  it("splits leftover across grow columns, leftmost taking the rounding extra", () => {
    const cols = [recorder(["a"]), recorder(["b"]), recorder(["c"])];
    hstack(
      cols.map((c): Column => ({ child: c.build, size: "grow" })),
      { gap: 0 },
    )(20);
    expect(cols.map((c) => c.widths[0])).toEqual([7, 7, 6]);
  });

  it("pads inner cells to their exact column so neighbours align", () => {
    const out = hstack([
      { child: lines("ab"), size: 5 },
      { child: lines("x"), size: 3 },
    ])(9);
    expect(out).toEqual(["ab    x"]);
  });

  it("pads shorter columns with blank cells to the tallest column", () => {
    const out = hstack(
      [
        { child: lines("a1", "a2"), size: 2 },
        { child: lines("b"), size: 2 },
      ],
      { gap: 1 },
    )(5);
    expect(out).toEqual(["a1 b", "a2"]);
  });

  it("aligns a column's cells right within the column", () => {
    const out = hstack([
      { child: lines("ab"), size: 4, align: "right" },
      { child: lines("x"), size: "grow" },
    ])(8);
    expect(out).toEqual(["  ab x"]);
  });

  it("truncates an over-wide cell inside its column, ANSI and wide glyphs included", () => {
    const out = hstack([
      { child: lines(`${RED}abcdef${RESET}`), size: 4 },
      { child: lines("漢漢漢"), size: 4 },
      { child: lines("end"), size: "grow" },
    ])(14);
    for (const row of out) expect(visibleWidth(row)).toBeLessThanOrEqual(14);
    expect(out[0]).toContain("…");
  });

  it("clips fixed columns left to right when they exceed the width", () => {
    const a = recorder(["a"]);
    const b = recorder(["b"]);
    hstack(
      [
        { child: a.build, size: 10 },
        { child: b.build, size: 10 },
      ],
      { gap: 0 },
    )(6);
    expect(a.widths).toEqual([6]);
    expect(b.widths).toEqual([]);
  });

  it("renders nothing for no columns", () => {
    expect(hstack([])(20)).toEqual([]);
  });
});

describe("core/tui responsive behavior", () => {
  it("collapses below the breakpoint into a vertical stack at full width", () => {
    const a = recorder(["left"]);
    const b = recorder(["right"]);
    const row = hstack(
      [
        { child: a.build, size: "grow" },
        { child: b.build, size: "grow" },
      ],
      { collapseBelow: 40 },
    );
    expect(row(20)).toEqual(["left", "right"]);
    expect(a.widths).toEqual([20]);
    expect(b.widths).toEqual([20]);
  });

  it("stays horizontal at and above the breakpoint", () => {
    const out = hstack(
      [
        { child: lines("left"), size: "grow" },
        { child: lines("right"), size: "grow" },
      ],
      { collapseBelow: 40 },
    )(40);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("left");
    expect(out[0]).toContain("right");
  });

  it("never emits an over-wide row at 20/40/60 columns", () => {
    const layout = vstack([
      box(lines("header that is fairly long for narrow terminals"), { align: "center" }),
      hstack(
        [
          { child: lines("漢漢漢漢 label"), size: 12 },
          { child: lines(`${RED}value value value${RESET}`), size: "grow" },
          { child: lines("9,999"), size: 7, align: "right" },
        ],
        { collapseBelow: 30 },
      ),
    ]);
    for (const width of [20, 40, 60]) {
      for (const row of layout(width)) {
        expect(visibleWidth(row), `width ${width}: ${JSON.stringify(row)}`).toBeLessThanOrEqual(
          width,
        );
      }
    }
  });

  it("degrades without garbling at pathological widths", () => {
    const row = hstack([
      { child: lines("abcdef"), size: "grow" },
      { child: lines("xyz"), size: "grow" },
    ]);
    for (const width of [1, 2, 3]) {
      for (const line of row(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
    expect(() => row(0)).not.toThrow();
  });
});
