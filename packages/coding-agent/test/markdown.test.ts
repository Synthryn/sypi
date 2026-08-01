import { describe, expect, it } from "vitest";
import { plainFallback, renderMarkdown, wrapSpans } from "../../../core/markdown.ts";
import { visibleWidth } from "../../../core/width.ts";

const STYLE = {
  fg: (_color: string, text: string): string => text,
  bold: (text: string): string => text,
  italic: (text: string): string => text,
  underline: (text: string): string => text,
};

describe("core/markdown display width", () => {
  it("wraps ten double-width glyphs within ten columns", () => {
    const result = renderMarkdown("界".repeat(10), STYLE, { width: 10 });

    expect(result.lines).toEqual(["界".repeat(5), "界".repeat(5)]);
    for (const line of result.lines) expect(visibleWidth(line)).toBeLessThanOrEqual(10);
  });

  it("keeps combining sequences and ASCII content intact", () => {
    const combined = "e\u0301".repeat(10);

    expect(renderMarkdown(combined, STYLE, { width: 10 }).lines).toEqual([combined]);
    expect(wrapSpans([{ text: "abcdefghij" }], 10)).toEqual([[{ text: "abcdefghij" }]]);
  });

  it("hard-slices wide fallback text by display columns", () => {
    const lines = plainFallback("界".repeat(10), 10);

    expect(lines).toEqual(["界".repeat(5), "界".repeat(5)]);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(10);
  });
});
