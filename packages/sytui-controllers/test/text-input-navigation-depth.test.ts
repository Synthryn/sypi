import { describe, expect, it } from "vitest";

import {
  TextInputNavigationCache,
  findWordBackward,
  findWordForward,
  lineRanges,
} from "../src/text-input-navigation.ts";

describe("TextInputNavigationCache", () => {
  it("publishes frozen logical lines and reuses a value's cached segments", () => {
    const cache = new TextInputNavigationCache();
    const lines = cache.lines("one\r\ntwo");
    const secondLines = cache.lines("one\r\ntwo");
    const words = cache.words("one\r\ntwo");
    const secondWords = cache.words("one\r\ntwo");

    expect(Object.isFrozen(lines)).toBe(true);
    expect(Object.isFrozen(lines[0])).toBe(true);
    expect(lines).toBe(secondLines);
    expect(words).toBe(secondWords);
    expect(lines).toEqual([
      { start: 0, end: 3 },
      { start: 5, end: 8 },
    ]);
  });

  it("keeps cached word movement aligned with logical line separators", () => {
    const value = "one\r\ntwo";
    const words = new TextInputNavigationCache().words(value);

    expect(findWordForward(value, 0, words)).toBe(3);
    expect(findWordForward(value, 3, words)).toBe(value.length);
    expect(findWordBackward(value, value.length, words)).toBe(5);
  });

  it("returns frozen ranges for direct line-range callers", () => {
    const ranges = lineRanges("first\nsecond");
    expect(Object.isFrozen(ranges)).toBe(true);
    expect(ranges.every((range) => Object.isFrozen(range))).toBe(true);
  });
});
