import { describe, expect, it } from "vitest";

import { analyzeLineBreaks, LINE_BREAK_PROFILE, wrapLineBreaks } from "../src/line-break.ts";

describe("Unicode line breaking", () => {
  it("advertises the terminal subset instead of claiming full UAX #14", () => {
    const result = analyzeLineBreaks("text");

    expect(result.profile).toBe(LINE_BREAK_PROFILE);
    expect(result.profile).toMatchObject({
      conformance: "terminal-subset",
      officialFixture: "not-bundled",
      unicodeVersion: "17.0.0",
      ruleRevision: "55",
    });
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
});
