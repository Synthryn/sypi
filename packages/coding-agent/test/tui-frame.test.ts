import { visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  FRAME_GLYPHS,
  FRAME_HORIZONTAL,
  plainFrame,
  rule,
} from "../src/core/tui/frame.ts";
import type { Foreground } from "../src/core/tui/span.ts";

const fg: Foreground = (_color, text) => text;

describe("core/tui/frame", () => {
  it("owns the shared rounded and square glyph sets", () => {
    expect(FRAME_GLYPHS).toEqual({
      rounded: { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" },
      square: { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│" },
    });
    expect(FRAME_HORIZONTAL).toBe(FRAME_GLYPHS.rounded.h);
  });

  it("builds default, custom, and empty-character rules at live width", () => {
    expect(rule()(4)).toEqual(["────"]);
    expect(rule("=")(4)).toEqual(["===="]);
    expect(rule("")(3)).toEqual(["───"]);
    expect(rule()(2.9)).toEqual(["──"]);
    expect(rule()(-1)).toEqual([""]);
  });

  it("renders rounded body lines at the exact visible width", () => {
    const lines = plainFrame({ body: ["hello"], fg })(12);
    expect(lines).toEqual(["╭──────────╮", "│ hello    │", "╰──────────╯"]);
    for (const line of lines) expect(visibleWidth(line)).toBe(12);
  });

  it("selects square glyphs without changing frame geometry", () => {
    expect(plainFrame({ body: [], variant: "square", fg })(6)).toEqual([
      "┌────┐",
      "└────┘",
    ]);
  });

  it("truncates ANSI and wide body content before the border can wrap", () => {
    const lines = plainFrame({ body: ["\x1b[31m漢字abcdef\x1b[39m"], fg })(10);
    expect(lines[1]).toContain("…");
    for (const line of lines) expect(visibleWidth(line)).toBe(10);
  });
});
