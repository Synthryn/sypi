import assert from "node:assert";
import { describe, it } from "node:test";
import {
  ScrollView,
  scrollbarGeometry,
  thumbStartForTopOffset,
  topOffsetForThumbStart,
  type VirtualizedLines,
} from "../src/index.ts";
import { visibleWidth } from "../src/utils.ts";

const ESC = "\u{1b}";
const theme = {
  track: (text: string): string => `${ESC}[2m${text}${ESC}[22m`,
  thumb: (text: string): string => `${ESC}[1m${text}${ESC}[22m`,
};

void describe("ScrollView", () => {
  void it("renders a fixed-height top-anchored window", () => {
    const view = new ScrollView(["one", "two"], { height: 3 });

    assert.deepStrictEqual(view.render(10), ["one", "two", ""]);
    assert.strictEqual(view.scrollOffset, 0);
    assert.strictEqual(view.maxScrollOffset, 0);
  });

  void it("reads only the visible rows from a virtualized line source", () => {
    const reads: number[] = [];
    const source: VirtualizedLines = {
      length: 10_000,
      lineAt: (index) => {
        reads.push(index);
        return `row ${index}`;
      },
    };
    const view = new ScrollView(source, { height: 3, scrollbar: "always" });
    view.setScrollOffset(9_997);

    assert.deepStrictEqual(
      view.render(20).map((line) => line.replace(/[│█]/gu, "").trimEnd()),
      ["row 9997", "row 9998", "row 9999"],
    );
    assert.deepStrictEqual(reads, [9_997, 9_998, 9_999]);
  });

  void it("keeps shared thumb geometry pinned to both content endpoints", () => {
    const geometry = scrollbarGeometry(100, 10);

    assert.strictEqual(thumbStartForTopOffset(0, geometry), 0);
    assert.strictEqual(
      thumbStartForTopOffset(geometry.maxOffset, geometry) + geometry.thumbSize,
      geometry.height,
    );
    assert.strictEqual(topOffsetForThumbStart(0, geometry), 0);
    assert.strictEqual(topOffsetForThumbStart(geometry.travel, geometry), geometry.maxOffset);
  });

  void it("clamps offsets as content and height change", () => {
    const view = new ScrollView(["one", "two", "three", "four", "five"], {
      height: 2,
      scrollbar: false,
    });

    view.scrollBy(100);
    assert.strictEqual(view.scrollOffset, 3);
    assert.deepStrictEqual(view.render(10), ["four", "five"]);

    view.setLines(["one", "two"]);
    assert.strictEqual(view.scrollOffset, 0);

    view.setHeight(1);
    view.scrollToEnd();
    assert.strictEqual(view.scrollOffset, 1);

    view.setHeight(4);
    assert.strictEqual(view.scrollOffset, 0);
    assert.deepStrictEqual(view.render(10), ["one", "two", "", ""]);

    view.setScrollOffset(Number.POSITIVE_INFINITY);
    assert.strictEqual(view.scrollOffset, 0);
  });

  void it("handles arrow, page, home, and end keys", () => {
    const view = new ScrollView(
      Array.from({ length: 12 }, (_, index) => `row ${index}`),
      { height: 4 },
    );

    assert.strictEqual(view.handleKey("\x1b[B"), true);
    assert.strictEqual(view.scrollOffset, 1);
    assert.strictEqual(view.handleKey("\x1b[6~"), true);
    assert.strictEqual(view.scrollOffset, 4);
    assert.strictEqual(view.handleKey("\x1b[F"), true);
    assert.strictEqual(view.scrollOffset, 8);
    assert.strictEqual(view.handleKey("\x1b[A"), true);
    assert.strictEqual(view.scrollOffset, 7);
    assert.strictEqual(view.handleKey("\x1b[5~"), true);
    assert.strictEqual(view.scrollOffset, 4);
    assert.strictEqual(view.handleKey("\x1b[H"), true);
    assert.strictEqual(view.scrollOffset, 0);
    assert.strictEqual(view.handleKey("x"), false);

    view.handleInput("\x1b[B");
    assert.strictEqual(view.scrollOffset, 1);
  });

  void it("keeps the optional scrollbar inside changing widths", () => {
    const view = new ScrollView(["\x1b[31malphabet\x1b[0m", "界界界", "three", "four", "five"], {
      height: 3,
      theme,
    });
    view.setScrollOffset(1);

    for (const width of [8, 4, 1, 0]) {
      const lines = view.render(width);
      assert.strictEqual(lines.length, 3);
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      assert.strictEqual(view.scrollOffset, 1);
    }

    assert.deepStrictEqual(view.render(0), ["", "", ""]);
  });

  void it("supports automatic, forced, and disabled scrollbar modes", () => {
    const view = new ScrollView(["one", "two"], {
      height: 2,
      scrollbar: "auto",
      theme: { track: () => "T", thumb: () => "B" },
    });

    assert.deepStrictEqual(view.render(5), ["one", "two"]);
    view.setScrollbar("always");
    assert.deepStrictEqual(view.render(5), ["one B", "two B"]);
    view.setScrollbar("never");
    view.setLines(["alpha", "beta", "gamma"]);
    assert.deepStrictEqual(view.render(5), ["alpha", "beta"]);
  });

  void it("rejects wide scrollbar glyphs and width-expanding styles", () => {
    const view = new ScrollView(["alpha", "beta", "gamma"], {
      height: 2,
      scrollbar: "always",
      trackChar: "界",
      thumbChar: "界",
      theme: { track: () => "wide", thumb: () => "wide" },
    });

    const lines = view.render(5);
    assert.ok(lines.every((line) => visibleWidth(line) === 5));
  });
});
