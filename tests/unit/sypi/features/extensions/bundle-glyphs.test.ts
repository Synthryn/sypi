import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UNICODE_ICONS } from "../../../../../apps/sypi/src/theme/icons/table.ts";

// The symbol codepoints JetBrains Mono Nerd Font draws, read from the font file: a glyph outside
// them draws as an empty box in the terminals SyPi is checked in.
const font = JSON.parse(
  readFileSync(new URL("../../../../fixtures/font-symbols.json", import.meta.url), "utf8"),
) as { readonly ranges: readonly (readonly [string, string])[] };
const ranges = font.ranges.map(([from, to]) => [parseInt(from, 16), parseInt(to, 16)] as const);
const drawn = (codepoint: number) =>
  ranges.some(([from, to]) => codepoint >= from && codepoint <= to);

describe("bundle card glyphs", () => {
  const glyphs = Object.entries(UNICODE_ICONS).filter(([key]) =>
    key.startsWith("onboarding.text.bundleIcon"),
  );

  it("draws every default bundle icon with a glyph the font has, one cell wide", () => {
    expect(glyphs.length).toBeGreaterThanOrEqual(12);
    const missing = glyphs.filter(([, glyph]) => {
      const points = Array.from(glyph, (char) => char.codePointAt(0) ?? 0);
      return points.length !== 1 || !points.every((point) => point < 0x370 || drawn(point));
    });
    expect(missing).toEqual([]);
  });

  it("refuses a glyph the font lacks", () => {
    // U+2726 (four-pointed star) was the Agent icon and drew as a box.
    expect(drawn(0x2726)).toBe(false);
    expect(drawn(0x229b)).toBe(true);
  });
});
