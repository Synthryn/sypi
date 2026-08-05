import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import { card, frameCard } from "../../../coding-agent/src/core/tui/card.ts";
import { tuiComponent } from "../../../coding-agent/src/core/tui/component.ts";
import { visibleWidth } from "../../../coding-agent/src/core/tui/width.ts";

/** Identity colouring — geometry is what these tests assert. */
const fg: Fg = (_color, text) => text;
const theme = { fg, bg: (_color: string, text: string): string => text };

describe("core/tui/card frameCard", () => {
  it("still frames to exactly the given width (moved, re-exported unchanged)", () => {
    const lines = frameCard("header", ["body"], "hint", 40, fg);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(visibleWidth(line)).toBe(40);
  });
});

describe("core/tui/card card", () => {
  it("builds every line to exactly the render width", () => {
    const build = card({ title: "Read", status: "ok", body: ["hello"], hint: "more", theme });
    const lines = build(50);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(visibleWidth(line)).toBe(50);
  });

  it("right-aligns the status marker on the header rule", () => {
    const [top] = card({ title: "Read", status: "DONE", theme })(50);
    const line = top ?? "";
    expect(line).toContain("Read");
    expect(line).toContain("DONE");
    expect(line.indexOf("Read")).toBeLessThan(line.indexOf("DONE"));
    expect(visibleWidth(line)).toBe(50);
  });

  it("drops the status marker when width runs out", () => {
    const [top] = card({ title: "t".repeat(20), status: "STATUS", theme })(18);
    const line = top ?? "";
    expect(line).not.toContain("STATUS");
    expect(visibleWidth(line)).toBe(18);
  });

  it("truncates an over-wide body line instead of wrapping the border", () => {
    const lines = card({ title: "x", body: ["y".repeat(100)], theme })(20);
    expect(lines[1]).toContain("…");
    for (const line of lines) expect(visibleWidth(line)).toBe(20);
  });

  it("drops the footer hint when it will not fit", () => {
    const hint = "a very long hint that will not fit at all in here";
    const lines = card({ title: "x", hint, theme })(20);
    expect(lines.at(-1) ?? "").not.toContain(hint);
    expect(visibleWidth(lines.at(-1) ?? "")).toBe(20);
  });

  it("keeps the footer hint while it fits", () => {
    const lines = card({ title: "x", hint: "ctrl+o for full output", theme })(60);
    expect(lines.at(-1) ?? "").toContain("ctrl+o for full output");
  });

  it("stays width-safe at a pathological one column when mounted", () => {
    const build = card({ title: "title", status: "s", body: ["body"], hint: "h", theme });
    const lines = tuiComponent({ render: build }).render(1);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(1);
  });

  it("arms an opaque panel bg over every line without changing visible width", () => {
    const open = "\x1b[48;5;236m";
    const close = "\x1b[49m";
    const panelBackground = (line: string): string => open + line + close;
    const lines = card({
      title: "Read",
      body: ["hello"],
      hint: "more",
      theme,
      panelBackground,
    })(50);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.startsWith(open)).toBe(true); // panel bg armed at the line start
      expect(line.endsWith(close)).toBe(true); // and closed at the line end
      expect(visibleWidth(line)).toBe(50); // pure SGR — geometry untouched
    }
  });
});
