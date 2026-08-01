import { describe, expect, it } from "vitest";
import { EXPAND_HINT, type Fg, frameCard, linesComponent } from "../../../core/card.ts";
import { visibleWidth } from "../../../core/width.ts";

/** Identity colouring — geometry is what these tests assert. */
const fg: Fg = (_color, text) => text;

describe("core/card frameCard", () => {
  it("builds every line to exactly the given width", () => {
    const lines = frameCard("header", ["body"], EXPAND_HINT, 40, fg);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(visibleWidth(line)).toBe(40);
  });

  it("truncates an over-wide header and body line instead of wrapping a border", () => {
    const lines = frameCard("h".repeat(100), ["b".repeat(100)], undefined, 30, fg);
    expect(lines[0]).toContain("…");
    expect(lines[1]).toContain("…");
    for (const line of lines) expect(visibleWidth(line)).toBe(30);
  });

  it("drops the footer hint when width runs out", () => {
    const hint = "a very long hint that cannot fit";
    const lines = frameCard("h", [], hint, 20, fg);
    expect(lines.at(-1)).not.toContain(hint);
    expect(visibleWidth(lines.at(-1) ?? "")).toBe(20);
  });

  it("keeps the footer hint while it fits", () => {
    const lines = frameCard("h", [], EXPAND_HINT, 60, fg);
    expect(lines.at(-1)).toContain(EXPAND_HINT);
  });
});

describe("core/card linesComponent", () => {
  it("caches per width and rebuilds on width change or invalidate", () => {
    let calls = 0;
    const component = linesComponent((width) => {
      calls += 1;
      return [`w${width}`];
    });
    expect(component.render(20)).toEqual(["w20"]);
    component.render(20);
    expect(calls).toBe(1);
    expect(component.render(30)).toEqual(["w30"]);
    expect(calls).toBe(2);
    component.invalidate();
    component.render(30);
    expect(calls).toBe(3);
  });

  it("clamps over-wide lines so a card can never crash the renderer", () => {
    const component = linesComponent(() => ["x".repeat(50)]);
    const [line] = component.render(10);
    expect(visibleWidth(line ?? "")).toBeLessThanOrEqual(10);
  });
});
