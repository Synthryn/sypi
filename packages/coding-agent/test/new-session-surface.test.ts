import { beforeEach, describe, expect, it } from "vitest";
import { NewSessionComponent } from "../src/modes/interactive/components/new-session-surface.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { visibleWidth } from "@synthryn/sypi-tui";

/** Drop ANSI color escapes so row content can be asserted on plain text. */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu");
const strip = (text: string): string => text.replace(ANSI_ESCAPE, "");

describe("NewSessionComponent (the /new slate surface)", () => {
  beforeEach(() => initTheme("dark"));

  it("renders wordmark, confirmation, and the action hints", () => {
    const lines = new NewSessionComponent().render(80);
    const text = strip(lines.join("\n"));
    expect(text).toContain("sypi");
    expect(text).toContain("✓ new session started");
    expect(text).toContain("type a request to start");
    expect(text).toContain("Use /settings to configure");
  });

  it("centers every line's content in the surface width", () => {
    const lines = strip(new NewSessionComponent().render(60).join("\n")).split("\n");
    for (const line of lines) {
      if (line.trim() === "") continue;
      // The padding scheme pads only the left of each line, so measure the
      // content span's midpoint instead of comparing flanking spaces.
      const leading = line.length - line.trimStart().length;
      const contentWidth = visibleWidth(line.trim());
      const contentCenter = leading + contentWidth / 2;
      expect(Math.abs(contentCenter - 30)).toBeLessThanOrEqual(1.5);
      // Never overflows the surface.
      expect(visibleWidth(line)).toBeLessThanOrEqual(60);
    }
  });

  it("stays a centered text block at 20 columns (the gem is too wide)", () => {
    const lines = strip(new NewSessionComponent().render(20).join("\n")).split("\n");
    expect(lines.some((line) => line.includes("sypi"))).toBe(true);
    expect(lines.some((line) => line.includes("✓ new session"))).toBe(true);
    for (const line of lines) {
      if (line === "") continue;
      expect(visibleWidth(line)).toBeLessThanOrEqual(20);
    }
  });

  it("produces no stray duplicate gem rows", () => {
    const lines = new NewSessionComponent().render(80);
    // The gem block is the only mark source: one leading gem, one wordmark.
    const gemRows = lines.filter((line) => strip(line).includes("█") || strip(line).includes("%"));
    expect(gemRows.length).toBeLessThanOrEqual(12);
    const wordmarks = lines.filter((line) => strip(line).trim() === "sypi");
    expect(wordmarks).toHaveLength(1);
  });
});
