import { describe, expect, it } from "vitest";
import {
  compile,
  narrows,
  type Query,
} from "../../../../../apps/sypi/src/features/find-bar/search.ts";

const query = (text: string, rest: Partial<Query> = {}): Query => ({
  text,
  caseSensitive: false,
  regex: false,
  wholeWord: false,
  ...rest,
});
const found = (q: Query, text: string, limit = 100) => compile(q, limit)?.ranges(text);

describe("matcher", () => {
  it("finds every occurrence regardless of case by default and takes the text literally", () => {
    expect(found(query("a.b"), "A.B axb a.b")).toEqual([
      [0, 3],
      [8, 11],
    ]);
  });

  it("match case tells upper and lower apart", () => {
    expect(found(query("Foo", { caseSensitive: true }), "Foo foo FOO")).toEqual([[0, 3]]);
  });

  it("reads a regular expression only when asked, and says so when it does not compile", () => {
    expect(found(query("o+", { regex: true }), "foo boo")).toEqual([
      [1, 3],
      [5, 7],
    ]);
    expect(compile(query("(", { regex: true }), 10)).toBeUndefined();
  });

  it("whole word skips matches inside longer words, accents and digits included", () => {
    const word = query("cat", { wholeWord: true });
    expect(found(word, "cat concat cat2 écat (cat)")).toEqual([
      [0, 3],
      [22, 25],
    ]);
  });

  it("empty matches never count or loop", () => {
    const empty = compile(query("x*", { regex: true }), 10);
    expect(empty?.ranges("abc")).toEqual([]);
    expect(empty?.has("abc")).toBe(false);
    expect(empty?.ranges("axxb")).toEqual([[1, 3]]);
  });

  it("stops at the limit", () => {
    expect(found(query("a"), "aaaaaa", 3)).toHaveLength(3);
  });

  it("only a plain longer query narrows the previous one", () => {
    expect(narrows(query("ab"), query("abc"))).toBe(true);
    expect(narrows(query("ab"), query("a"))).toBe(false);
    expect(narrows(query("ab"), query("abc", { caseSensitive: true }))).toBe(false);
    expect(narrows(query("ab", { wholeWord: true }), query("abc", { wholeWord: true }))).toBe(
      false,
    );
    expect(narrows(query("a.", { regex: true }), query("a.b", { regex: true }))).toBe(false);
    expect(narrows(query("AB"), query("xabc"))).toBe(true);
  });
});
