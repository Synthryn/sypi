import { Text, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
  TranscriptSection,
  type TranscriptSectionTheme,
} from "../src/modes/interactive/components/transcript-section.ts";
import type { ThemeColor } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const identityTheme: TranscriptSectionTheme = {
  bold: (text) => text,
  fg: (_color, text) => text,
};

describe("TranscriptSection", () => {
  it("reuses a rendered section until its inputs are invalidated", () => {
    let boldCalls = 0;
    let foregroundCalls = 0;
    const section = new TranscriptSection({
      label: "tool",
      lines: ["cached output"],
      borderColor: "borderAccent",
      theme: {
        bold: (text) => {
          boldCalls += 1;
          return text;
        },
        fg: (_color, text) => {
          foregroundCalls += 1;
          return text;
        },
      },
    });

    section.render(80);
    const firstBoldCalls = boldCalls;
    const firstForegroundCalls = foregroundCalls;
    section.render(80);

    expect(boldCalls).toBe(firstBoldCalls);
    expect(foregroundCalls).toBe(firstForegroundCalls);

    section.setLines(["updated output"]);
    section.render(80);
    expect(boldCalls).toBeGreaterThan(firstBoldCalls);
    expect(foregroundCalls).toBeGreaterThan(firstForegroundCalls);
  });

  it("sizes short sections to their content instead of filling the viewport", () => {
    const section = new TranscriptSection({
      label: "tool · read",
      lines: ["package.json"],
      borderColor: "borderAccent",
      theme: identityTheme,
    });

    const lines = section.render(100);
    expect(lines.map(visibleWidth)).toEqual([20, 20, 20]);
    expect(lines[0]).toContain("tool · read");
    expect(lines[1]).toContain("package.json");
  });

  it("wraps at twenty columns and never exceeds the viewport", () => {
    const section = new TranscriptSection({
      label: "result · completed successfully",
      lines: ["a result line that needs to wrap instead of disappearing"],
      borderColor: "success",
      theme: identityTheme,
    });

    const lines = section.render(20);
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(stripAnsi(lines[0] ?? "")).toContain("result · comp…");
  });

  it("uses one frame around unframed content", () => {
    const section = new TranscriptSection({
      label: "thinking",
      lines: ["first", "second"],
      borderColor: "thinkingMedium",
      theme: identityTheme,
    });

    const lines = section.render(80);
    expect(lines.filter((line) => line.startsWith("╭"))).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith("╰"))).toHaveLength(1);
    expect(lines.slice(1, -1).every((line) => line.startsWith("│ ") && line.endsWith(" │"))).toBe(
      true,
    );
  });

  it("supports random-access content without changing the framed output", () => {
    const section = new TranscriptSection({
      label: "thinking",
      content: new Text("first line\nsecond line", 0, 0),
      contentPrefix: " ",
      borderColor: "thinkingMedium",
      maxWidth: 32,
      theme: identityTheme,
    });

    const expected = section.render(40);
    const source = section.getContentLines(40);
    const actual = Array.from({ length: source.length }, (_, index) => source.lineAt(index) ?? "");

    expect(actual).toEqual(expected);
  });

  it("applies the requested semantic color to all section chrome", () => {
    const colors: ThemeColor[] = [];
    const sectionTheme: TranscriptSectionTheme = {
      bold: (text) => text,
      fg: (color, text) => {
        colors.push(color);
        return text;
      },
    };
    const section = new TranscriptSection({
      label: "result",
      lines: ["failed"],
      borderColor: "error",
      theme: sectionTheme,
    });

    section.render(40);
    expect(colors).not.toHaveLength(0);
    expect(new Set(colors)).toEqual(new Set<ThemeColor>(["error"]));
  });

  it("updates streamed content without changing its bounded geometry", () => {
    const section = new TranscriptSection({
      label: "tool · scratch",
      lines: ["starting"],
      borderColor: "border",
      maxWidth: 32,
      theme: identityTheme,
    });

    section.setLabel("result · scratch");
    section.setLines(["a completed result that is wider than the section"]);
    section.setBorderColor("success");

    const lines = section.render(120);
    expect(lines.every((line) => visibleWidth(line) <= 32)).toBe(true);
    expect(lines[0]).toContain("result · scratch");
    expect(lines.length).toBeGreaterThan(3);
  });
});
