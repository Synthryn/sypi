import { describe, expect, it } from "vitest";
import { cells, clip, fitCells, graphemes } from "../../../../apps/sypi/src/text/graphemes.ts";

describe("graphemes", () => {
  it("splits plain text and box drawing one character at a time", () => {
    expect(graphemes("ab ─│")).toEqual(["a", "b", " ", "─", "│"]);
  });

  it("keeps combining marks, emoji sequences and CRLF together", () => {
    expect(graphemes("e\u0301x")).toEqual(["e\u0301", "x"]);
    expect(graphemes("\u{1F468}\u200D\u{1F469}!")).toEqual(["\u{1F468}\u200D\u{1F469}", "!"]);
    expect(graphemes("\u2764\uFE0F")).toEqual(["\u2764\uFE0F"]);
    expect(graphemes("a\r\nb")).toEqual(["a", "\r\n", "b"]);
  });
});

describe("cells", () => {
  it("counts a picture emoji as two cells", () => {
    expect(cells("\u2705")).toBe(2);
    expect(cells("\u26A0\uFE0F")).toBe(2);
    expect(cells("\u26A0")).toBe(1);
  });

  it("counts a keycap as two cells", () => {
    expect(cells("1\uFE0F\u20E3")).toBe(2);
  });
});

describe("clip", () => {
  it("keeps text that fits and cuts the rest with an ellipsis within the cells", () => {
    expect(clip("hello", 5)).toBe("hello");
    expect(clip("hello world", 6)).toBe("hello\u2026");
  });
});

describe("fitCells", () => {
  it("cuts wide characters, emoji and tabs by the cells they take, not by their number", () => {
    expect(fitCells("\u6F22\u5B57\u6F22\u5B57", 8)).toBe("\u6F22\u5B57\u6F22\u5B57");
    expect(fitCells("\u6F22\u5B57\u6F22\u5B57", 7)).toBe("\u6F22\u5B57\u6F22\u2026");
    expect(fitCells("a\u2705b", 3)).toBe("a\u2026");
    expect(fitCells("a\tbc", 5)).toBe("a\t\u2026");
    expect(fitCells("hello", 5)).toBe("hello");
  });
});
