import { describe, expect, it } from "vitest";

import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import {
  Diff,
  MAX_DIFF_INTRA_LINE_GRAPHEMES,
  MAX_DIFF_LINE_LENGTH,
  MAX_DIFF_MATERIALIZED,
  MAX_DIFF_SPANS_PER_LINE,
  type DiffLineInput,
  type DiffSpan,
} from "../src/index.ts";
import { semanticRole } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 12;

function renderAt(element: UIElement, columns: number): RenderedElement {
  const rendered = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: ROWS },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return rendered.value;
}

function textOf(element: UIElement): string {
  const value = element.props.text;
  return (typeof value === "string" ? value : "") + element.children.map(textOf).join("");
}

function required(element: UIElement | undefined): UIElement {
  if (element === undefined) throw new Error("missing test element");
  return element;
}

function adversarialDiffRow(index: number): DiffLineInput {
  if (index % 2 === 0) {
    return { id: index, kind: "removed", content: "a".repeat(128) };
  }
  return { id: index, kind: "added", content: "b".repeat(128) };
}

function wideAdversarialDiffRow(index: number): DiffLineInput {
  if (index % 2 === 0) {
    return {
      id: index,
      kind: "removed",
      content: "a".repeat(MAX_DIFF_INTRA_LINE_GRAPHEMES),
    };
  }
  return {
    id: index,
    kind: "added",
    content: "b".repeat(MAX_DIFF_INTRA_LINE_GRAPHEMES),
  };
}

function operationBudgetDiffRow(index: number, before: string, after: string): DiffLineInput {
  if (index % 2 === 0) {
    return { id: index, kind: "removed", content: before };
  }
  return { id: index, kind: "added", content: after };
}

function expectBounded(rendered: RenderedElement, columns: number): void {
  expect(rendered.cellFrame).toMatchObject({ columns, rows: ROWS });
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(placement.visible).toBe(placement.clippedRect !== null);
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(ROWS);
  }
}

describe("SyTUI Diff surface", () => {
  it("computes a unified diff from before and after text", () => {
    const surface = Diff({
      before: ["same", "old value"],
      after: ["same", "new value", "added"],
      columns: 80,
    });

    expect(surface.props).toMatchObject({
      label: "diff",
      semantics: { role: "list", name: "diff", value: "2 additions, 1 deletions, 4 lines" },
    });
    expect(surface.children).toHaveLength(4);
    expect(textOf(surface)).toContain("-old value");
    expect(textOf(surface)).toContain("+new value");
    expect(textOf(surface)).toContain("+added");
    expect(surface.children.every((child) => semanticRole(child) === "listitem")).toBe(true);
  });

  it("parses a unified patch without treating file headers as additions", () => {
    const surface = Diff({
      diff: [
        "diff --git a/readme.md b/readme.md",
        "--- a/readme.md",
        "+++ b/readme.md",
        "@@ -1,2 +1,3 @@",
        " unchanged",
        "-old",
        "+new",
        "+another",
        "\\ No newline at end of file",
      ].join("\n"),
    });

    expect(surface.children.map((child) => child.props.label)).toEqual([
      "meta line",
      "meta line",
      "meta line",
      "hunk line",
      "context line",
      "removed line",
      "added line",
      "added line",
      "meta line",
    ]);
    expect(textOf(surface)).toContain("+new");
    expect(surface.children[2]?.props.label).toBe("meta line");
  });

  it("accepts structured rows, preserves ids, and keeps line numbers bounded", () => {
    const rows: readonly DiffLineInput[] = [
      { id: "one", kind: "context", content: "same", oldLine: 10, newLine: 20 },
      { id: "two", type: "removed", text: "gone" },
      { id: "three", kind: "added", content: "back" },
    ];
    const surface = Diff({ id: "changes", lines: rows, columns: 120, showLineNumbers: true });

    expect(surface.children.map((child) => child.props.id)).toEqual([
      "changes:diff-row:key-one",
      "changes:diff-row:key-two",
      "changes:diff-row:key-three",
    ]);
    expect(surface.children[1]?.props.semantics).toMatchObject({
      role: "listitem",
      name: "removed line",
      value: "gone",
    });
    expect(textOf(surface)).toContain("   10    20");
  });

  it.each(VIEWPORTS)("keeps unified output and semantics bounded at %i columns", (columns) => {
    const rendered = renderAt(
      Diff({
        before: "same\nold café 😀\n",
        after: "same\nnew café 😀\n",
        columns,
      }),
      columns,
    );
    expectBounded(rendered, columns);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "list")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "listitem")).toBe(true);
  });

  it("uses plain ASCII markers and omits paint hints in no-color mode", () => {
    const surface = Diff({
      before: "old",
      after: "new",
      columns: 20,
      noColor: true,
    });
    expect(textOf(surface)).toContain("-old");
    expect(textOf(surface)).toContain("+new");
    expect(surface.children.every((child) => child.children[0]?.props.style === undefined)).toBe(
      true,
    );
  });

  it("materializes a bounded prefix and reports truncation", () => {
    const lines = Array.from({ length: MAX_DIFF_MATERIALIZED + 20 }, (_, index) => ({
      id: index,
      kind: "context" as const,
      content: `line ${String(index)}`,
    }));
    const surface = Diff({ lines, maxLines: 7 });

    expect(surface.children).toHaveLength(7);
    expect(textOf(surface)).toContain("line 0");
    expect(textOf(surface)).toContain("diff truncated");
    expect(surface.props.semantics).toMatchObject({
      role: "list",
      value: "0 additions, 0 deletions, 2068 lines",
    });
  });

  it("renders an explicit empty state", () => {
    const surface = Diff({ emptyLabel: "working tree clean" });
    expect(surface.children[0]?.props).toMatchObject({
      text: "working tree clean",
      semantics: { role: "status", value: "working tree clean" },
    });
  });

  it("marks changed grapheme clusters without splitting emoji or combining text", () => {
    const surface = Diff({
      before: "name: 👩‍💻 café",
      after: "name: 🧑‍💻 café",
      columns: 80,
    });
    const removed = required(surface.children[0]);
    const added = required(surface.children[1]);

    expect(textOf(removed)).toContain("name: 👩‍💻 café");
    expect(textOf(added)).toContain("name: 🧑‍💻 café");
    expect(removed.children.some((child) => child.props.className === "bg-danger fg-text")).toBe(
      true,
    );
    expect(added.children.some((child) => child.props.className === "bg-success fg-text")).toBe(
      true,
    );
    expect(removed.children.map((child) => child.props.text)).toContain("👩‍💻");
  });

  it("accepts explicit bounded spans only when they cover the row exactly", () => {
    const spans: readonly DiffSpan[] = [
      { kind: "equal", text: "before " },
      { kind: "removed", text: "old" },
    ];
    const surface = Diff({
      lines: [{ kind: "removed", content: "before old", spans }],
      intraline: false,
    });
    expect(textOf(required(surface.children[0]))).toContain("before old");
    expect(() =>
      Diff({
        lines: [
          { kind: "removed", content: "before old", spans: [{ kind: "removed", text: "old" }] },
        ],
      }),
    ).toThrow(/cover the line content exactly/u);
  });

  it("falls back to visible text when explicit intraline spans exceed the bound", () => {
    const spans = Array.from({ length: MAX_DIFF_SPANS_PER_LINE + 1 }, () => ({
      kind: "equal" as const,
      text: "x",
    }));
    const surface = Diff({ lines: [{ kind: "context", spans }] });

    expect(surface.children).toHaveLength(1);
    expect(surface.children[0]?.children).toHaveLength(1);
    expect(textOf(surface)).toContain("diff intraline spans truncated");
  });

  it("caps sparse oversized span collections before scanning them", () => {
    const spans = Array.from({ length: MAX_DIFF_SPANS_PER_LINE + 1 }, () => ({
      kind: "equal" as const,
      text: "x",
    }));
    const surface = Diff({ lines: [{ kind: "context", spans }], intraline: false });

    expect(surface.children).toHaveLength(1);
    expect(textOf(surface)).toContain("diff intraline spans truncated");
  });

  it.each(VIEWPORTS)("keeps intraline rows bounded at %i columns", (columns) => {
    const rendered = renderAt(Diff({ before: "old 😀", after: "new 🧑‍💻", columns }), columns);
    expectBounded(rendered, columns);
    expect(rendered.cellFrame.columns).toBe(columns);
  });

  it("falls back to line-level rows when the intraline work budget is exhausted", () => {
    const rows = Array.from({ length: 1_024 }, (_, index) => adversarialDiffRow(index));
    expect(() => Diff({ lines: rows, maxLines: rows.length })).not.toThrow();
    expect(Diff({ lines: rows, maxLines: rows.length }).children).toHaveLength(rows.length);
  });

  it("uses a bounded line fallback before high-cost LCS alignment", () => {
    const before = Array.from(
      { length: 400 },
      (_, index) => `before ${String(index)} ${"x".repeat(1_024)}`,
    );
    const after = Array.from(
      { length: 400 },
      (_, index) => `after ${String(index)} ${"y".repeat(1_024)}`,
    );

    const surface = Diff({ before, after, maxLines: 12, intraline: false });

    expect(surface.children).toHaveLength(12);
    expect(textOf(surface)).toContain("diff truncated");
    expect(() => renderAt(surface, 20)).not.toThrow();
  });

  it("keeps 512 alternating 2048-grapheme rows line-level", () => {
    const rows = Array.from({ length: 512 }, (_, index) => wideAdversarialDiffRow(index));
    const surface = Diff({ lines: rows, maxLines: rows.length });

    expect(surface.children).toHaveLength(rows.length);
    expect(surface.children[0]?.children).toHaveLength(1);
    expect(surface.children[1]?.children).toHaveLength(1);
  });

  it("stops materializing intraline operations after the component budget", () => {
    const before = Array.from({ length: 128 }, (_, index) =>
      String.fromCodePoint(0xe000 + index),
    ).join("");
    const after = Array.from({ length: 128 }, (_, index) =>
      String.fromCodePoint(0xf000 + index),
    ).join("");
    const rows = Array.from({ length: 260 }, (_, index) =>
      operationBudgetDiffRow(index, before, after),
    );
    const surface = Diff({ lines: rows, maxLines: rows.length });

    expect(surface.children[0]?.children.length).toBeGreaterThan(1);
    expect(surface.children[258]?.children).toHaveLength(1);
  });

  it("budgets grapheme scans across long line pairs", () => {
    const before = `a${"\u0301".repeat(MAX_DIFF_LINE_LENGTH - 1)}`;
    const after = "b";
    const rows = Array.from({ length: 192 }, (_, index) =>
      operationBudgetDiffRow(index, before, after),
    );
    const surface = Diff({ lines: rows, maxLines: rows.length });

    expect(surface.children[0]?.children.length).toBeGreaterThan(1);
    expect(surface.children[180]?.children).toHaveLength(1);
  });

  it("fails soft after admitting only one pair of distinct long lines", () => {
    const rows = Array.from({ length: 32 }, (_, index) =>
      operationBudgetDiffRow(
        index,
        `${String(index)}:a${"\u0301".repeat(MAX_DIFF_LINE_LENGTH - 4)}`,
        "b",
      ),
    );
    const surface = Diff({ lines: rows, maxLines: rows.length });

    expect(surface.children[0]?.children.length).toBeGreaterThan(1);
    expect(surface.children[30]?.children).toHaveLength(1);
  });

  it("falls back instead of throwing when generated spans exceed the per-line cap", () => {
    const width = MAX_DIFF_SPANS_PER_LINE + 128;
    const before = Array.from({ length: width }, (_, index) =>
      String.fromCodePoint(0x1000 + index),
    ).join("");
    const after = Array.from({ length: width }, (_, index) =>
      String.fromCodePoint(0x2000 + index),
    ).join("");

    const surface = Diff({ before, after });
    expect(surface.children).toHaveLength(2);
    expect(surface.children[0]?.children.length).toBeLessThanOrEqual(1);
    expect(MAX_DIFF_INTRA_LINE_GRAPHEMES).toBeGreaterThan(width);
  });

  it("caps explicit span work across the whole component", () => {
    const spanKinds = ["equal", "removed"] as const;
    const spans = Array.from({ length: MAX_DIFF_SPANS_PER_LINE }, (_, index) => ({
      kind: spanKinds[index % spanKinds.length],
      text: "x",
    }));
    const rows = Array.from({ length: 256 }, (_, index) => ({
      id: index,
      kind: "context" as const,
      content: "x".repeat(MAX_DIFF_SPANS_PER_LINE),
      spans,
    }));

    const surface = Diff({ lines: rows, maxLines: MAX_DIFF_MATERIALIZED, intraline: false });

    expect(surface.children).toHaveLength(rows.length);
    expect(surface.children[0]?.children.length).toBeGreaterThan(1);
    expect(surface.children.at(-1)?.children).toHaveLength(1);
  });

  it("falls back before materializing oversized explicit span text", () => {
    const spans = Array.from({ length: MAX_DIFF_SPANS_PER_LINE }, () => ({
      kind: "equal" as const,
      text: "x".repeat(MAX_DIFF_LINE_LENGTH),
    }));
    const surface = Diff({ lines: [{ kind: "context", spans }], intraline: false });

    expect(surface.children).toHaveLength(1);
    expect(textOf(surface)).toContain("diff intraline spans truncated");
  });

  it("bounds structured line sanitization before materializing the row", () => {
    const source = `${"x".repeat(MAX_DIFF_LINE_LENGTH * 2)}\u001bhidden`;
    const surface = Diff({
      lines: [{ kind: "context", content: source }],
      columns: 20,
      intraline: false,
    });

    expect(textOf(required(surface.children[0]))).toHaveLength(MAX_DIFF_LINE_LENGTH + 1);
    expect(textOf(required(surface.children[0]))).not.toContain("hidden");
  });
});
