import assert from "node:assert";
import { describe, it } from "node:test";
import { SelectList } from "../src/components/select-list.ts";
import type { RenderContext, RenderedRegion } from "../src/pointer-regions.ts";
import { visibleWidth } from "../src/utils.ts";

const testTheme = {
  selectedPrefix: (text: string) => text,
  selectedText: (text: string) => text,
  description: (text: string) => text,
  scrollInfo: (text: string) => text,
  noMatch: (text: string) => text,
};

const stripAnsi = (text: string): string =>
  text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "gu"), "");

const visibleIndexOf = (line: string, text: string): number => {
  const index = line.indexOf(text);
  assert.notEqual(index, -1);
  return visibleWidth(line.slice(0, index));
};

void describe("SelectList", () => {
  void it("normalizes multiline descriptions to single line", () => {
    const items = [
      {
        value: "test",
        label: "test",
        description: "Line one\nLine two\nLine three",
      },
    ];

    const list = new SelectList(items, 5, testTheme);
    const rendered = list.render(100);

    assert.ok(rendered.length > 0);
    assert.ok(!rendered[0].includes("\n"));
    assert.ok(rendered[0].includes("Line one Line two Line three"));
  });

  void it("keeps descriptions aligned when the primary text is truncated", () => {
    const items = [
      { value: "short", label: "short", description: "short description" },
      {
        value: "very-long-command-name-that-needs-truncation",
        label: "very-long-command-name-that-needs-truncation",
        description: "long description",
      },
    ];

    const list = new SelectList(items, 5, testTheme);
    const rendered = list.render(80);

    assert.equal(
      visibleIndexOf(rendered[0], "short description"),
      visibleIndexOf(rendered[1], "long description"),
    );
  });

  void it("uses the configured minimum primary column width", () => {
    const items = [
      { value: "a", label: "a", description: "first" },
      { value: "bb", label: "bb", description: "second" },
    ];

    const list = new SelectList(items, 5, testTheme, {
      minPrimaryColumnWidth: 12,
      maxPrimaryColumnWidth: 20,
    });
    const rendered = list.render(80);

    assert.equal(rendered[0].indexOf("first"), 14);
    assert.equal(rendered[1].indexOf("second"), 14);
  });

  void it("uses the configured maximum primary column width", () => {
    const items = [
      {
        value: "very-long-command-name-that-needs-truncation",
        label: "very-long-command-name-that-needs-truncation",
        description: "first",
      },
      { value: "short", label: "short", description: "second" },
    ];

    const list = new SelectList(items, 5, testTheme, {
      minPrimaryColumnWidth: 12,
      maxPrimaryColumnWidth: 20,
    });
    const rendered = list.render(80);

    assert.equal(visibleIndexOf(rendered[0], "first"), 22);
    assert.equal(visibleIndexOf(rendered[1], "second"), 22);
  });

  void it("allows overriding primary truncation while preserving description alignment", () => {
    const items = [
      {
        value: "very-long-command-name-that-needs-truncation",
        label: "very-long-command-name-that-needs-truncation",
        description: "first",
      },
      { value: "short", label: "short", description: "second" },
    ];

    const list = new SelectList(items, 5, testTheme, {
      minPrimaryColumnWidth: 12,
      maxPrimaryColumnWidth: 12,
      truncatePrimary: ({ text, maxWidth }) => {
        if (text.length <= maxWidth) {
          return text;
        }

        return `${text.slice(0, Math.max(0, maxWidth - 1))}…`;
      },
    });
    const rendered = list.render(80);

    assert.ok(rendered[0].includes("…"));
    assert.equal(visibleIndexOf(rendered[0], "first"), visibleIndexOf(rendered[1], "second"));
  });

  void it("marks default label and description truncation with an ellipsis", () => {
    const items = [
      {
        value: "very-long-command-name-that-needs-truncation",
        label: "very-long-command-name-that-needs-truncation",
        description: "a description long enough that the remaining width clips it before the end",
      },
    ];

    const wide = new SelectList(items, 5, testTheme, {
      minPrimaryColumnWidth: 16,
      maxPrimaryColumnWidth: 16,
    });
    const wideRow = stripAnsi(wide.render(60)[0]);
    // both the clipped primary column and the clipped description carry the marker
    assert.ok(wideRow.slice(0, 20).includes("…"));
    assert.ok(wideRow.trimEnd().endsWith("…"));

    const narrow = new SelectList(items, 5, testTheme);
    assert.ok(stripAnsi(narrow.render(24)[0]).trimEnd().endsWith("…"));
  });

  void it("keeps category gaps and pointer rows aligned", () => {
    const regions: RenderedRegion[] = [];
    const context = (row = 0): RenderContext => ({
      publish: (region) => regions.push({ ...region, row: row + region.row }),
      offset: (rows, _columns = 0) => context(row + rows),
    });
    const list = new SelectList(
      [
        { value: "appearance", label: "appearance" },
        { value: "context", label: "context" },
        { value: "tools", label: "tools" },
      ],
      5,
      testTheme,
      { itemGap: 1 },
    );

    const lines = list.render(40, context());
    assert.equal(lines[1], "");
    assert.equal(regions.find((region) => region.id === "select-item-1")?.row, 2);
    assert.equal(regions.find((region) => region.id === "select-item-2")?.row, 4);
    assert.equal(
      regions.every((region) => region.activateOnRelease),
      true,
    );
  });

  void it("treats q as cancel", () => {
    let cancelled = 0;
    const list = new SelectList([{ value: "one", label: "one" }], 5, testTheme);
    list.onCancel = () => {
      cancelled += 1;
    };
    list.handleInput("q");
    assert.equal(cancelled, 1);
  });

  void it("pages by keyboard and clamps wheel momentum at the ends", () => {
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    const list = new SelectList(
      ["one", "two", "three", "four", "five"].map((value) => ({ value, label: value })),
      3,
      testTheme,
    );

    list.render(40, context);
    regions[0]?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    assert.equal(list.getSelectedItem()?.value, "one");

    list.handleInput("\x1b[6~");
    list.handleInput("\x1b[6~");
    assert.equal(list.getSelectedItem()?.value, "five");

    regions.length = 0;
    list.render(40, context);
    regions.at(-1)?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    assert.equal(list.getSelectedItem()?.value, "five");

    list.handleInput("\x1b[B");
    assert.equal(list.getSelectedItem()?.value, "one");
  });
});
