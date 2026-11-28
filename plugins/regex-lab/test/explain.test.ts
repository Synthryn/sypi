import { expect, it } from "vitest";
import { parse } from "../src/explain.ts";
import { risks } from "../src/risk.ts";

const texts = (pattern: string, flags = "") => parse(pattern, flags).tokens.map((t) => t.text);
const meaning = (pattern: string, at: number, flags = "") =>
  parse(pattern, flags).tokens[at]?.meaning;

it("splits a pattern into tokens and joins plain letters into one text", () => {
  expect(texts(String.raw`^\d{3}-(?<city>[a-z]+)\s*$`)).toEqual([
    "^",
    String.raw`\d`,
    "{3}",
    "-",
    "(?<city>",
    "[a-z]",
    "+",
    ")",
    String.raw`\s`,
    "*",
    "$",
  ]);
  expect(texts("abc+")).toEqual(["ab", "c", "+"]);
});

it("explains escapes, anchors, dot and classes, following the flags", () => {
  expect(meaning(String.raw`\d`, 0)).toBe("a digit (0-9)");
  expect(meaning("^", 0)).toBe("the start of the input");
  expect(meaning("^", 0, "m")).toBe("the start of a line");
  expect(meaning(".", 0)).toBe("any character except a new line");
  expect(meaning(".", 0, "s")).toBe("any character, new lines included");
  expect(meaning("abc", 0, "i")).toBe("the text “abc” (any letter case)");
  expect(meaning(String.raw`[^a-z\d_]`, 0)).toBe(
    String.raw`any one character not in: a-z, \d (digit), _`,
  );
  expect(meaning(String.raw`\u{1F600}`, 0, "u")).toBe("the character U+1F600");
  expect(meaning(String.raw`\p{L}`, 0, "u")).toBe("a character with the Unicode property L");
  expect(meaning(String.raw`\.`, 0)).toBe("the character “.” itself");
});

it("explains quantifiers including lazy ones and bounds", () => {
  expect(meaning("a+?", 1)).toBe(
    "repeat the previous token one or more times, as few as possible (lazy)",
  );
  expect(meaning("a{2,5}", 1)).toContain("between 2 and 5 times");
  expect(meaning("a{3}", 1)).toContain("exactly 3 times");
  expect(meaning("a{2,}", 1)).toContain("2 or more times");
  expect(meaning("a?", 1)).toContain("optional");
  // a brace that is not a quantifier is plain text
  expect(texts("a{x}")).toEqual(["a{x}"]);
});

it("numbers capture groups, names them, and labels where each group ends", () => {
  const parsed = parse(String.raw`(a)(?:b)(?<year>\d+)(?=c)\k<year>\1`, "");
  expect(parsed.captures).toEqual([undefined, "year"]);
  const meanings = parsed.tokens.map((t) => t.meaning);
  expect(meanings[0]).toBe("start of capture group 1");
  expect(meanings.at(2)).toBe("end of the capture group 1");
  expect(meanings).toContain("start of capture group 2, named “year”");
  expect(meanings).toContain("start of a lookahead: what follows must match, but is not consumed");
  expect(meanings).toContain("the same text the group named “year” matched");
  expect(meanings).toContain("the same text capture group 1 matched");
});

it("indents what sits inside groups", () => {
  expect(parse("(a(b))", "").tokens.map((t) => t.depth)).toEqual([0, 1, 1, 2, 1, 0]);
});

const found = (pattern: string) =>
  risks(parse(pattern, "").tokens).map((risk) => [risk.level, risk.at]);

it("flags a repeated group that repeats something inside as high risk", () => {
  expect(found("(a+)+$")).toEqual([["high", 0]]);
  expect(found(String.raw`^(\w+\s?)*$`)).toEqual([["high", 1]]);
  expect(found("((a*)b)*")).toEqual([["high", 0]]);
});

it("flags overlapping alternatives inside a repeated group", () => {
  expect(found("(a|a)+")).toEqual([["high", 0]]);
  expect(found("(a|aa)*")).toEqual([["medium", 0]]);
});

it("flags the same open-ended repeat twice in a row", () => {
  expect(found(String.raw`\s*\s*x`)).toEqual([["medium", 0]]);
});

it("leaves ordinary patterns alone", () => {
  for (const safe of [
    String.raw`^\d{3}-\d{4}$`,
    "(ab)+",
    "(a|b)+",
    String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
    "a+b+",
    "(a{2})+",
  ])
    expect(found(safe), safe).toEqual([]);
});
