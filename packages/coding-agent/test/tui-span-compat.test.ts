import { describe, expect, it } from "vitest";
import {
  legacyBackgroundSpan,
  legacySpan,
  legacyStyledWidth,
  renderLegacyStyledText,
} from "../src/core/tui/span.ts";

const foreground = (color: string, text: string): string => `<${color}>${text}</${color}>`;
const background = (color: string, text: string): string => `[${color}]${text}[/${color}]`;

describe("core/tui/span legacy compatibility", () => {
  it("constructs the root-compatible foreground and background shapes", () => {
    expect(legacySpan("error", "bad")).toEqual({ role: "error", content: ["bad"] });
    expect(legacyBackgroundSpan("selectedBg", "row")).toEqual({
      bg: "selectedBg",
      content: ["row"],
    });
  });

  it("preserves nested foreground roles across reset-safe runs", () => {
    const text = legacySpan("error", "a", legacySpan("accent", "b"), "c");
    expect(renderLegacyStyledText(text, foreground)).toBe(
      "<error>a</error><accent>b</accent><error>c</error>",
    );
  });

  it("applies background roles only when a background painter is supplied", () => {
    const text = legacyBackgroundSpan("selectedBg", legacySpan("accent", "x"));
    expect(renderLegacyStyledText(text, foreground)).toBe("<accent>x</accent>");
    expect(renderLegacyStyledText(text, foreground, background)).toBe(
      "[selectedBg]<accent>x</accent>[/selectedBg]",
    );
  });

  it("coalesces adjacent runs and discards empty content", () => {
    const text = legacySpan("dim", "a", "", "b");
    expect(renderLegacyStyledText(text, foreground)).toBe("<dim>ab</dim>");
  });

  it("measures visible columns for ANSI and wide glyphs", () => {
    expect(legacyStyledWidth(legacySpan("accent", "\x1b[31m漢\x1b[39m", "ab"))).toBe(4);
    expect(legacyStyledWidth([])).toBe(0);
  });
});
