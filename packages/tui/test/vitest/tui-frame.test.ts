import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { FRAME_GLYPHS, plainFrame, rule } from "../../../../core/tui/index.ts";
import { visibleWidth } from "../../../../core/width.ts";

/** Identity colouring — geometry/glyphs are what these tests assert. */
const fg: Fg = (_color, text) => text;

describe("core/tui/frame rule", () => {
  it("fills the render width with the frame horizontal glyph by default", () => {
    expect(rule()(10)).toEqual([FRAME_GLYPHS.rounded.h.repeat(10)]);
  });

  it("repeats a custom char and floors at zero width", () => {
    expect(rule("=")(4)).toEqual(["===="]);
    expect(rule("-")(-3)).toEqual([""]);
  });

  it("falls back to the frame glyph for an empty char", () => {
    expect(rule("")(3)).toEqual(["───"]);
  });
});

describe("core/tui/frame plainFrame", () => {
  it("wraps body lines in a rounded border built to exactly the width", () => {
    const lines = plainFrame({ body: ["hi"], fg })(20);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(visibleWidth(line)).toBe(20);
    expect(lines[0]?.startsWith(FRAME_GLYPHS.rounded.tl)).toBe(true);
    expect(lines.at(-1)?.startsWith(FRAME_GLYPHS.rounded.bl)).toBe(true);
    expect(lines[1]?.startsWith(FRAME_GLYPHS.rounded.v)).toBe(true);
  });

  it("draws the square variant when asked", () => {
    const [top] = plainFrame({ body: [], variant: "square", fg })(12);
    expect(top?.startsWith(FRAME_GLYPHS.square.tl)).toBe(true);
    expect(top?.endsWith(FRAME_GLYPHS.square.tr)).toBe(true);
  });

  it("truncates an over-wide body line instead of wrapping the border", () => {
    const lines = plainFrame({ body: ["y".repeat(100)], fg })(20);
    expect(lines[1]).toContain("…");
    for (const line of lines) expect(visibleWidth(line)).toBe(20);
  });
});
