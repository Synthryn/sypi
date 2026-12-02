import { expect, it } from "vitest";
import {
  clip,
  clipLine,
  isRecord,
  oneLine,
  plural,
} from "../../../packages/plugin-sdk/src/text.ts";

it("clips to the limit with a closing ellipsis and leaves short text alone", () => {
  expect(clip("abcdef", 4)).toBe("abc…");
  expect(clip("abcd", 4)).toBe("abcd");
  expect(clip("abc", 0)).toBe("…");
});

it("puts text on one line before clipping it", () => {
  expect(oneLine("  a\n\t b  ")).toBe("a b");
  expect(clipLine("one\ntwo three", 6)).toBe("one t…");
});

it("counts regular and irregular plurals", () => {
  expect(plural(1, "file")).toBe("1 file");
  expect(plural(0, "file")).toBe("0 files");
  expect(plural(2, "match", "matches")).toBe("2 matches");
});

it("takes plain objects only as records", () => {
  expect(isRecord({})).toBe(true);
  expect([null, [], "x"].some(isRecord)).toBe(false);
});
