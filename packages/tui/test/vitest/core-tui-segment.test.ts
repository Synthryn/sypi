import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { span } from "../../../../core/tui/index.ts";
import { createSegmentBar, type SegmentSpec } from "../../../../core/tui/segment.ts";
import { visibleWidth } from "../../../../core/width.ts";

const RED = "\x1b[31m";
const RESET = "\x1b[39m";
const plain: Fg = (_color, text) => text;
const color: Fg = (c, text) => (c === "error" ? `${RED}${text}${RESET}` : text);

const texts = (specs: readonly SegmentSpec[]): unknown[] => specs.map((s) => s.text);

describe("core/tui segment bar", () => {
  it("joins live segments in registration order with the separator", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: "cost", priority: 5 }));
    bar.register(() => ({ text: "cache", priority: 2 }));
    expect(bar.render(40, plain)).toBe("cost · cache");
  });

  it("skips a provider that returns undefined", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: "a", priority: 1 }));
    bar.register(() => undefined);
    bar.register(() => ({ text: "b", priority: 1 }));
    expect(bar.render(40, plain)).toBe("a · b");
  });

  it("drops the lowest-priority segment first when the line will not fit", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: "aaaa", priority: 1 }));
    bar.register(() => ({ text: "bbbb", priority: 5 }));
    expect(texts(bar.fit(20))).toEqual(["aaaa", "bbbb"]);
    expect(texts(bar.fit(6))).toEqual(["bbbb"]);
  });

  it("breaks a priority tie by dropping the rightmost segment", () => {
    const bar = createSegmentBar();
    for (const t of ["aa", "bb", "cc"]) bar.register(() => ({ text: t, priority: 1 }));
    expect(texts(bar.fit(10))).toEqual(["aa", "bb"]);
  });

  it("keeps and truncates the last survivor rather than blanking the bar", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: "aaaaaaaa", priority: 1 }));
    expect(bar.fit(5)).toHaveLength(1);
    const line = bar.render(5, plain);
    expect(visibleWidth(line)).toBeLessThanOrEqual(5);
    expect(line).toContain("…");
  });

  it("never drops a sticky segment, holding the floor even when it overflows", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: "cost", priority: 1, sticky: true }));
    bar.register(() => ({ text: "cache", priority: 1, sticky: true }));
    bar.register(() => ({ text: "cwd", priority: 5 }));
    // the droppable high-priority `cwd` goes first, then the sticky floor stays
    expect(texts(bar.fit(12))).toEqual(["cost", "cache"]);
    // both sticky and still over-wide: kept anyway, render truncates the line
    expect(texts(bar.fit(4))).toEqual(["cost", "cache"]);
    expect(visibleWidth(bar.render(4, plain))).toBeLessThanOrEqual(4);
  });

  it("renders the named empty state when nothing is live", () => {
    const bar = createSegmentBar({ empty: "statusline: no segments" });
    bar.register(() => undefined);
    expect(bar.render(40, plain)).toBe("statusline: no segments");
  });

  it("paints segment text through the theme", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: span("error", "err"), priority: 1 }));
    expect(bar.render(40, color)).toBe(`${RED}err${RESET}`);
  });

  it("stays within 20/40/60 columns", () => {
    const bar = createSegmentBar();
    bar.register(() => ({ text: "branch main", priority: 9 }));
    bar.register(() => ({ text: "context 42%", priority: 5 }));
    bar.register(() => ({ text: "cost $1.20", priority: 1 }));
    for (const width of [20, 40, 60]) {
      expect(visibleWidth(bar.render(width, plain))).toBeLessThanOrEqual(width);
    }
  });
});
