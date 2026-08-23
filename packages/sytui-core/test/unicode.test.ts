import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

import { describe, expect, it } from "vitest";

import {
  getUnicodeProfile,
  renderUnicode,
  segmentUnicode,
  type UnicodeRenderResult,
  type UnicodeSegmentation,
} from "../src/index.ts";

interface OfficialGraphemeVector {
  readonly source: string;
  readonly boundaries: readonly (readonly [number, number])[];
}

const OFFICIAL_GRAPHEME_VECTORS = parseOfficialGraphemeVectors(
  readFileSync(new URL("./fixtures/GraphemeBreakTest-17.0.0.txt", import.meta.url), "utf8"),
);

function requireSegmentation(result: ReturnType<typeof segmentUnicode>): UnicodeSegmentation {
  if (!result.ok) throw new Error(`unexpected segmentation failure: ${result.error.code}`);
  return result.value;
}

function requireRender(result: ReturnType<typeof renderUnicode>): UnicodeRenderResult {
  if (!result.ok) throw new Error(`unexpected render failure: ${result.error.code}`);
  return result.value;
}

function parseOfficialGraphemeVectors(input: string): readonly OfficialGraphemeVector[] {
  const vectors: OfficialGraphemeVector[] = [];
  for (const line of input.split("\n")) {
    const body = line.split("#", 1)[0]?.trim() ?? "";
    if (body.length === 0) continue;
    const tokens = body.split(/\s+/u);
    const groups: string[] = [];
    let current = "";
    for (let index = 1; index < tokens.length; index += 2) {
      if (tokens[index - 1] === "÷" && current.length > 0) {
        groups.push(current);
        current = "";
      }
      current += String.fromCodePoint(Number.parseInt(tokens[index] ?? "", 16));
    }
    if (current.length > 0) groups.push(current);
    let offset = 0;
    const boundaries = groups.map((group) => {
      const start = offset;
      offset += group.length;
      return [start, offset] as const;
    });
    vectors.push({ source: groups.join(""), boundaries });
  }
  return Object.freeze(vectors);
}

function officialGraphemeFailures(): readonly string[] {
  const failures: string[] = [];
  OFFICIAL_GRAPHEME_VECTORS.forEach((vector, index) => {
    const result = segmentUnicode({ text: vector.source });
    if (!result.ok) {
      failures.push(`vector ${index}: ${result.error.code}`);
      return;
    }
    const actual = result.value.clusters.map((cluster) => [cluster.sourceStart, cluster.sourceEnd]);
    if (JSON.stringify(actual) !== JSON.stringify(vector.boundaries)) {
      failures.push(
        `vector ${index}: ${JSON.stringify(actual)} != ${JSON.stringify(vector.boundaries)}`,
      );
    }
  });
  return Object.freeze(failures);
}

describe("SyTUI Unicode profiles and spans", () => {
  it("passes every Unicode 17 GraphemeBreakTest vector", () => {
    expect(OFFICIAL_GRAPHEME_VECTORS).toHaveLength(766);
    expect(officialGraphemeFailures()).toEqual([]);
  });

  it("keeps profile revisions and ambiguous-width behavior explicit", () => {
    const narrow = getUnicodeProfile();
    const wide = getUnicodeProfile("sytui-unicode-17-cjk-wide-v1");

    expect(narrow.unicodeVersion).toBe("17.0.0");
    expect(narrow.graphemeRevision).toBe("47");
    expect(narrow.lineBreakRevision).toBe("55");
    expect(narrow.eastAsianWidthRevision).toBe("44");
    expect(narrow.ambiguousWidth).toBe(1);
    expect(wide.ambiguousWidth).toBe(2);
    expect(narrow.hash).toMatch(/^[a-f0-9]{64}$/u);
    expect(narrow.hash).not.toBe(wide.hash);

    expect(
      requireSegmentation(segmentUnicode({ text: "·", profile: narrow.id })).clusters[0]?.width,
    ).toBe(1);
    expect(
      requireSegmentation(segmentUnicode({ text: "·", profile: wide.id })).clusters[0]?.width,
    ).toBe(2);
  });

  it("follows extended grapheme boundaries for combining marks, flags, emoji, and Indic conjuncts", () => {
    const segmentation = requireSegmentation(segmentUnicode({ text: "a\u0301🇺🇸👩‍💻क्ष" }));

    expect(segmentation.clusters.map((cluster) => cluster.text)).toEqual([
      "a\u0301",
      "🇺🇸",
      "👩‍💻",
      "क्ष",
    ]);
    expect(segmentation.clusters.map((cluster) => cluster.width)).toEqual([1, 2, 2, 1]);
    expect(segmentation.clusters.every((cluster) => cluster.sourceEnd > cluster.sourceStart)).toBe(
      true,
    );
  });

  it("replaces malformed UTF-16 and UTF-8 without changing valid source offsets", () => {
    const utf16 = requireSegmentation(segmentUnicode({ text: "ok\ud800!" }));
    expect(utf16.clusters.map((cluster) => cluster.text)).toEqual(["o", "k", "�", "!"]);
    expect(utf16.diagnostics).toEqual([
      expect.objectContaining({
        code: "SYTUI_UNICODE_MALFORMED_INPUT",
        sourceStart: 2,
        sourceEnd: 3,
        count: 1,
      }),
    ]);

    const utf8 = requireSegmentation(segmentUnicode({ text: new Uint8Array([0xc3, 0x28, 0x61]) }));
    expect(utf8.clusters.map((cluster) => cluster.text)).toEqual(["�", "(", "a"]);
    expect(utf8.clusters[0]).toMatchObject({ sourceStart: 0, sourceEnd: 1, kind: "replacement" });
    expect(utf8.diagnostics[0]).toMatchObject({ sourceStart: 0, sourceEnd: 1, count: 1 });
  });

  it("turns tabs, controls, and line endings into safe visible or structural clusters", () => {
    const segmentation = requireSegmentation(segmentUnicode({ text: "A\tB\r\n\u001b" }));
    expect(segmentation.clusters.map((cluster) => cluster.kind)).toEqual([
      "text",
      "tab",
      "text",
      "hard-break",
      "control",
    ]);
    expect(segmentation.clusters[1]).toMatchObject({ text: "   ", width: 3 });
    expect(segmentation.clusters[3]).toMatchObject({ text: "", width: 0 });
    expect(segmentation.clusters[4]).toMatchObject({ text: "\\x1B", width: 4 });

    const rendered = requireRender(
      renderUnicode({ text: "A\tB\r\n\u001b", columns: 8, rows: 2, semanticOwner: "test" }),
    );
    expect(rendered.spans.map((span) => [span.row, span.startColumn, span.text])).toEqual([
      [0, 0, "A"],
      [0, 1, "   "],
      [0, 4, "B"],
      [1, 0, "\\x1B"],
    ]);
  });

  it("wraps whole clusters and never emits an orphan continuation", () => {
    const wrapped = requireRender(renderUnicode({ text: "A界B", columns: 3, rows: 2 }));
    expect(
      wrapped.spans.map((span) => [span.row, span.startColumn, span.width, span.text]),
    ).toEqual([
      [0, 0, 1, "A"],
      [0, 1, 2, "界"],
      [1, 0, 1, "B"],
    ]);
    expect(wrapped.cells).toEqual([
      { row: 0, column: 0, kind: "head", spanId: "0:span-0" },
      { row: 0, column: 1, kind: "head", spanId: "0:span-1" },
      { row: 0, column: 2, kind: "continuation", spanId: "0:span-1", headOffset: 1 },
      { row: 1, column: 0, kind: "head", spanId: "0:span-2" },
    ]);
    expect(wrapped.spans[1]?.semanticOwner).toBe("0");
    expect(wrapped.spans[1]?.hitOwner).toBeNull();
    expect(Object.isFrozen(wrapped.cells[2])).toBe(true);

    const clipped = requireRender(
      renderUnicode({
        text: "A界B",
        columns: 2,
        rows: 1,
        wrap: false,
        semanticOwner: "surface",
        hitOwner: "button",
      }),
    );
    expect(clipped.spans.map((span) => span.text)).toEqual(["A", "B"]);
    expect(clipped.cells).toHaveLength(2);
    expect(clipped.spans[0]).toMatchObject({ semanticOwner: "surface", hitOwner: "button" });
  });

  it("uses canonical line-break opportunities instead of splitting words or punctuation", () => {
    const words = requireRender(renderUnicode({ text: "hello world", columns: 6, rows: 2 }));
    expect(
      words.spans
        .filter((span) => span.row === 0)
        .map((span) => span.text)
        .join(""),
    ).toBe("hello ");
    expect(
      words.spans
        .filter((span) => span.row === 1)
        .map((span) => span.text)
        .join(""),
    ).toBe("world");

    const punctuation = requireRender(renderUnicode({ text: "foo,bar", columns: 3, rows: 3 }));
    expect(
      [0, 1, 2].map((row) =>
        punctuation.spans
          .filter((span) => span.row === row)
          .map((span) => span.text)
          .join(""),
      ),
    ).toEqual(["foo", ",", "bar"]);

    const cjk = requireRender(renderUnicode({ text: "界界", columns: 2, rows: 2 }));
    expect(cjk.spans.map((span) => [span.row, span.text])).toEqual([
      [0, "界"],
      [1, "界"],
    ]);

    const narrow = requireRender(renderUnicode({ text: "abcdefgh", columns: 3, rows: 3 }));
    expect(
      [0, 1, 2].map((row) =>
        narrow.spans
          .filter((span) => span.row === row)
          .map((span) => span.text)
          .join(""),
      ),
    ).toEqual(["abc", "def", "gh"]);
  });

  it("keeps combining, emoji, and CRLF clusters intact through canonical wrapping", () => {
    const combining = requireRender(renderUnicode({ text: "a\u0301b", columns: 1, rows: 2 }));
    expect(
      combining.spans.map((span) => [span.row, span.text, span.sourceStart, span.sourceEnd]),
    ).toEqual([
      [0, "a\u0301", 0, 2],
      [1, "b", 2, 3],
    ]);

    const emoji = requireRender(renderUnicode({ text: "👩‍💻x", columns: 2, rows: 2 }));
    expect(emoji.spans.map((span) => [span.row, span.text])).toEqual([
      [0, "👩‍💻"],
      [1, "x"],
    ]);

    const crlf = requireRender(renderUnicode({ text: "a\r\nb", columns: 1, rows: 2 }));
    expect(
      crlf.spans.map((span) => [span.row, span.text, span.sourceStart, span.sourceEnd]),
    ).toEqual([
      [0, "a", 0, 1],
      [1, "b", 3, 4],
    ]);
  });

  it("uses profile tab stops while applying canonical line-break ranges", () => {
    const rendered = requireRender(renderUnicode({ text: "a\tb", columns: 4, rows: 2 }));

    expect(rendered.spans.map((span) => [span.row, span.startColumn, span.text])).toEqual([
      [0, 0, "a"],
      [0, 1, "   "],
      [1, 0, "b"],
    ]);
  });

  it("uses the canonical line-break path for long CJK and emoji text", () => {
    const text = "界".repeat(3) + "👩‍💻".repeat(3) + "abc";
    const rendered = requireRender(renderUnicode({ text, columns: 2, rows: 8 }));

    expect(
      rendered.spans.map((span) => [span.row, span.startColumn, span.width, span.text]),
    ).toEqual([
      [0, 0, 2, "界"],
      [1, 0, 2, "界"],
      [2, 0, 2, "界"],
      [3, 0, 2, "👩‍💻"],
      [4, 0, 2, "👩‍💻"],
      [5, 0, 2, "👩‍💻"],
      [6, 0, 1, "a"],
      [6, 1, 1, "b"],
      [7, 0, 1, "c"],
    ]);
    expect(
      rendered.spans
        .toSorted((left, right) => left.sourceStart - right.sourceStart)
        .map((span) => text.slice(span.sourceStart, span.sourceEnd))
        .join(""),
    ).toBe(text);
    expect(rendered.cells.map((cell) => cell.row)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7,
    ]);
  });

  it("keeps narrow canonical wrapping within a bounded scaling budget", () => {
    const clusterCount = 12_000;
    const text = "a".repeat(clusterCount);
    const samples: number[] = [];

    for (let sample = 0; sample < 3; sample += 1) {
      const started = performance.now();
      const rendered = requireRender(renderUnicode({ text, columns: 1, rows: clusterCount }));
      samples.push(performance.now() - started);
      expect(rendered.spans).toHaveLength(clusterCount);
      expect(rendered.spans[0]).toMatchObject({ sourceStart: 0, sourceEnd: 1 });
      expect(rendered.spans.at(-1)).toMatchObject({
        sourceStart: clusterCount - 1,
        sourceEnd: clusterCount,
      });
    }

    const median = samples.toSorted((left, right) => left - right)[1];
    expect(median).toBeLessThan(800);
  });

  it("keeps repeated graphemes atomic when a pane is one column wide", () => {
    const text = "界👩‍💻界👩‍💻a";
    const rendered = requireRender(renderUnicode({ text, columns: 1, rows: 5 }));

    expect(rendered.spans.map((span) => [span.row, span.text, span.width])).toEqual([
      [0, "�", 1],
      [1, "�", 1],
      [2, "�", 1],
      [3, "�", 1],
      [4, "a", 1],
    ]);
    expect(rendered.cells.map((cell) => cell.kind)).toEqual([
      "head",
      "head",
      "head",
      "head",
      "head",
    ]);
    expect(
      rendered.spans
        .toSorted((left, right) => left.sourceStart - right.sourceStart)
        .map((span) => text.slice(span.sourceStart, span.sourceEnd))
        .join(""),
    ).toBe(text);
    expect(rendered.diagnostics).toEqual([
      expect.objectContaining({
        code: "SYTUI_UNICODE_CLUSTER_TOO_WIDE",
        count: 1,
      }),
    ]);
  });

  it("treats Unicode paragraph separators as hard breaks", () => {
    const rendered = requireRender(renderUnicode({ text: "a\u2028b", columns: 4, rows: 2 }));
    expect(rendered.spans.map((span) => [span.row, span.text])).toEqual([
      [0, "a"],
      [1, "b"],
    ]);
    expect(
      requireSegmentation(segmentUnicode({ text: "a\u2028b" })).clusters.map(
        (cluster) => cluster.kind,
      ),
    ).toEqual(["text", "hard-break", "text"]);
  });

  it("uses a replacement cell and diagnostic when a cluster cannot fit a nonzero viewport", () => {
    const result = requireRender(renderUnicode({ text: "界", columns: 1, rows: 1 }));
    expect(result.spans).toEqual([
      expect.objectContaining({ text: "�", width: 1, sourceStart: 0, sourceEnd: 1 }),
    ]);
    expect(result.cells).toEqual([expect.objectContaining({ kind: "head", column: 0 })]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "SYTUI_UNICODE_CLUSTER_TOO_WIDE",
        sourceStart: 0,
        sourceEnd: 1,
      }),
    ]);
  });

  it("returns typed failures for unsafe dimensions and empty viewports", () => {
    const failure = renderUnicode({ text: "x", columns: -1, rows: 1 });
    expect(failure).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" } });

    const empty = requireRender(renderUnicode({ text: "abc", columns: 0, rows: 0 }));
    expect(empty.spans).toEqual([]);
    expect(empty.cells).toEqual([]);
    expect(empty.usedRows).toBe(0);
  });
});
