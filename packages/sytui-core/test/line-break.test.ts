import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { analyzeLineBreaks, LINE_BREAK_PROFILE, wrapLineBreaks } from "../src/line-break.ts";

const BREAK_MARKERS = Object.freeze({ prohibited: "×", allowed: "÷", mandatory: "÷" });
type BreakMarker = "×" | "÷";

interface OfficialLineBreakVector {
  readonly name: string;
  readonly codePoints: readonly number[];
  readonly markers: readonly BreakMarker[];
}

const OFFICIAL_LINE_BREAK_VECTORS = parseOfficialLineBreakVectors(
  readFileSync(new URL("./fixtures/LineBreakTest-17.0.0.bounded.txt", import.meta.url), "utf8"),
);

describe("Unicode line breaking", () => {
  it("advertises the terminal subset instead of claiming full UAX #14", () => {
    const result = analyzeLineBreaks("text");

    expect(result.profile).toBe(LINE_BREAK_PROFILE);
    expect(result.profile).toMatchObject({
      conformance: "terminal-subset",
      officialFixture: "bundled-bounded",
      unicodeVersion: "17.0.0",
      ruleRevision: "55",
      tailorings: ["break-after-infix-punctuation-for-narrow-viewports"],
    });
  });

  it("passes bounded selections from the Unicode 17 LineBreakTest corpus", () => {
    expect(OFFICIAL_LINE_BREAK_VECTORS).toHaveLength(14);
    for (const vector of OFFICIAL_LINE_BREAK_VECTORS) {
      const result = analyzeLineBreaks(String.fromCodePoint(...vector.codePoints));
      expect(lineBreakMarkers(result, vector.codePoints), vector.name).toEqual(
        expectedLineBreakMarkers(result, vector),
      );
    }
  });

  it("marks CRLF and Unicode paragraph separators as mandatory", () => {
    const result = analyzeLineBreaks("a\r\nb\u2028c");

    expect(result.clusters.map((cluster) => cluster.text)).toEqual(["a", "\r\n", "b", " ", "c"]);
    expect(result.boundaries.map(({ offset, kind }) => [offset, kind])).toEqual([
      [1, "prohibited"],
      [3, "mandatory"],
      [4, "prohibited"],
      [5, "mandatory"],
      [6, "mandatory"],
    ]);
  });

  it("offers opportunities after spaces and punctuation without breaking before them", () => {
    const result = analyzeLineBreaks("hello world foo-bar,qux");
    const opportunities = result.boundaries
      .filter(({ kind }) => kind === "allowed")
      .map(({ offset }) => offset);

    expect(opportunities).toEqual([6, 12, 16, 20]);
    expect(result.boundaries.find(({ offset }) => offset === 5)?.kind).toBe("prohibited");
    expect(result.boundaries.find(({ offset }) => offset === 15)?.kind).toBe("prohibited");
    expect(result.boundaries.find(({ offset }) => offset === 19)?.kind).toBe("prohibited");
  });

  it("only reports boundaries between complete grapheme clusters", () => {
    const result = analyzeLineBreaks("a\u0301🇺🇸👩‍💻b");

    expect(
      result.clusters.map((cluster) => [cluster.text, cluster.sourceStart, cluster.sourceEnd]),
    ).toEqual([
      ["a\u0301", 0, 2],
      ["🇺🇸", 2, 6],
      ["👩‍💻", 6, 11],
      ["b", 11, 12],
    ]);
    expect(result.boundaries.map(({ offset }) => offset)).toEqual([2, 6, 11, 12]);
  });

  it("keeps regional-indicator pairs together while allowing the next pair", () => {
    const result = analyzeLineBreaks("🇦🇧🇨");

    expect(result.boundaries.map(({ offset, kind }) => [offset, kind])).toEqual([
      [4, "allowed"],
      [6, "mandatory"],
    ]);
  });

  it("wraps at fitting opportunities and reports deterministic narrow-width overflow", () => {
    expect(wrapLineBreaks({ text: "ab cd", columns: 3 })).toEqual([
      expect.objectContaining({ text: "ab ", width: 3, overflow: false }),
      expect.objectContaining({ text: "cd", width: 2, overflow: false }),
    ]);
    expect(wrapLineBreaks({ text: "foo-bar", columns: 4 })).toEqual([
      expect.objectContaining({ text: "foo-", width: 4, overflow: false }),
      expect.objectContaining({ text: "bar", width: 3, overflow: false }),
    ]);
    expect(wrapLineBreaks({ text: "界", columns: 1 })).toEqual([
      expect.objectContaining({ text: "界", width: 2, overflow: true }),
    ]);
  });

  it("keeps CJK, combining marks, and ZWJ emoji intact while wrapping", () => {
    expect(wrapLineBreaks({ text: "界界", columns: 2 }).map((line) => line.text)).toEqual([
      "界",
      "界",
    ]);
    expect(wrapLineBreaks({ text: "a\u0301b", columns: 1 }).map((line) => line.text)).toEqual([
      "a\u0301",
      "b",
    ]);
    expect(wrapLineBreaks({ text: "👩‍💻x", columns: 2 }).map((line) => line.text)).toEqual([
      "👩‍💻",
      "x",
    ]);
  });

  it("keeps a long mixed-width stream source-preserving at a two-column boundary", () => {
    const text = "界".repeat(3) + "👩‍💻".repeat(3) + "abc";
    const lines = wrapLineBreaks({ text, columns: 2 });

    expect(lines.map((line) => line.text)).toEqual(["界", "界", "界", "👩‍💻", "👩‍💻", "👩‍💻", "ab", "c"]);
    expect(lines.map((line) => [line.width, line.overflow])).toEqual([
      [2, false],
      [2, false],
      [2, false],
      [2, false],
      [2, false],
      [2, false],
      [2, false],
      [1, false],
    ]);
    expect(lines.map((line) => text.slice(line.sourceStart, line.sourceEnd)).join("")).toBe(text);
    expect(lines.map((line) => [line.sourceStart, line.sourceEnd])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 8],
      [8, 13],
      [13, 18],
      [18, 20],
      [20, 21],
    ]);
  });

  it("keeps long narrow wrapping bounded and source-preserving", () => {
    const text = "alpha界👩‍💻 beta ".repeat(512);
    const lines = wrapLineBreaks({ text, columns: 7 });

    expect(lines.length).toBeGreaterThan(500);
    expect(lines.map(({ text: line }) => line).join("")).toBe(text);
    expect(lines.every((line) => fitsViewport(line.width, line.overflow, 7))).toBe(true);
    expect(lines[0]?.sourceStart).toBe(0);
    expect(lines.at(-1)?.sourceEnd).toBe(text.length);
  });

  it("splits long tokens only at grapheme boundaries and reports clipping risk", () => {
    expect(wrapLineBreaks({ text: "abcdef", columns: 3 }).map((line) => line.text)).toEqual([
      "abc",
      "def",
    ]);
    expect(wrapLineBreaks({ text: "界a", columns: 1 })).toEqual([
      expect.objectContaining({ text: "界", width: 2, overflow: true }),
      expect.objectContaining({ text: "a", width: 1, overflow: false }),
    ]);
  });

  it("preserves CRLF as one hard break while keeping the following line visible", () => {
    expect(wrapLineBreaks({ text: "a\r\nb", columns: 4 })).toEqual([
      expect.objectContaining({ text: "a", hardBreak: true, sourceEnd: 1 }),
      expect.objectContaining({ text: "b", hardBreak: false, sourceStart: 3 }),
    ]);
  });

  it("uses profile-supplied cluster widths and tab stops for fitting", () => {
    const lines = wrapLineBreaks({
      text: "a\tb",
      columns: 4,
      clusterWidths: [1, 0, 1],
      tabSize: 4,
    });

    expect(lines.map(({ text, width }) => [text, width])).toEqual([
      ["a\t", 4],
      ["b", 1],
    ]);
  });

  it("retains overflow evidence when a wide cluster ends at a hard break", () => {
    expect(wrapLineBreaks({ text: "界\n", columns: 1 })).toEqual([
      expect.objectContaining({ text: "界", width: 2, hardBreak: true, overflow: true }),
      expect.objectContaining({ text: "", hardBreak: false, overflow: false }),
    ]);
  });
});

function parseOfficialLineBreakVectors(input: string): readonly OfficialLineBreakVector[] {
  const vectors: OfficialLineBreakVector[] = [];
  for (const line of input.split("\n")) {
    const [body, comment] = line.split("#", 2);
    const tokens = (body ?? "").trim().split(/\s+/u).filter(Boolean);
    if (tokens.length === 0) continue;
    const markers = tokens.filter(isBreakMarker);
    const codePoints = tokens
      .filter((token) => !isBreakMarker(token))
      .map((token) => Number.parseInt(token, 16));
    if (markers.length !== codePoints.length + 1 || (markers[0] !== "×" && markers[0] !== "÷")) {
      throw new Error(`invalid bounded LineBreakTest vector: ${line}`);
    }
    vectors.push({
      name: comment?.trim() || `vector ${vectors.length}`,
      codePoints: Object.freeze(codePoints),
      markers: Object.freeze(markers.slice(1)),
    });
  }
  return Object.freeze(vectors);
}

function lineBreakMarkers(
  result: ReturnType<typeof analyzeLineBreaks>,
  codePoints: readonly number[],
): readonly BreakMarker[] {
  const boundaries = new Map(
    result.boundaries.map(({ offset, kind }) => [offset, BREAK_MARKERS[kind]]),
  );
  let offset = 0;
  return codePoints.map((codePoint) => {
    offset += String.fromCodePoint(codePoint).length;
    return boundaries.get(offset) ?? "×";
  });
}

function expectedLineBreakMarkers(
  result: ReturnType<typeof analyzeLineBreaks>,
  vector: OfficialLineBreakVector,
): readonly BreakMarker[] {
  const clusterEnds = new Set(result.clusters.map(({ sourceEnd }) => sourceEnd));
  let offset = 0;
  return vector.codePoints.map((codePoint, index) => {
    offset += String.fromCodePoint(codePoint).length;
    return clusterEnds.has(offset) ? (vector.markers[index] ?? "×") : "×";
  });
}

function fitsViewport(width: number, overflow: boolean, columns: number): boolean {
  return overflow || width <= columns;
}

function isBreakMarker(value: string): value is BreakMarker {
  return value === "×" || value === "÷";
}
