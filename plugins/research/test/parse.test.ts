import { describe, expect, it } from "vitest";
import { extractJson, parseFinding, parsePlan } from "../src/parse.ts";

describe("extractJson", () => {
  it("finds the object inside fences and chatter, and braces inside strings do not end it", () => {
    const text = 'Sure!\n```json\n{"answer": "uses {braces} and \\"quotes\\"", "n": 1}\n```\nDone.';
    expect(extractJson(text)).toEqual({ answer: 'uses {braces} and "quotes"', n: 1 });
  });
  it("skips a broken first candidate and finds a later one", () => {
    expect(extractJson('{"a": 1', "object")).toBeUndefined();
    expect(extractJson('see [1] then {"a": 2}', "object")).toEqual({ a: 2 });
  });
  it("is undefined when there is no JSON", () => {
    expect(extractJson("nothing here")).toBeUndefined();
  });
});

describe("parsePlan", () => {
  it("reads a JSON list, {questions} and {question} objects", () => {
    expect(parsePlan('["a?", "b?"]', 5)).toEqual(["a?", "b?"]);
    expect(parsePlan('{"questions": ["a?", {"question": "b?"}]}', 5)).toEqual(["a?", "b?"]);
  });
  it("falls back to numbered and bulleted lines", () => {
    expect(parsePlan("Plan:\n1. First?\n2) **Second?**\n- Third?\nnot a line", 5)).toEqual([
      "First?",
      "Second?",
      "Third?",
    ]);
  });
  it("drops repeats (also of questions already asked) and caps the count", () => {
    expect(parsePlan('["A?", "a?", "B?", "C?"]', 2)).toEqual(["A?", "B?"]);
    expect(parsePlan('["A?", "New?"]', 5, ["a?"])).toEqual(["New?"]);
  });
  it("is empty for text with no questions", () => {
    expect(parsePlan("I could not plan this.", 4)).toEqual([]);
    expect(parsePlan('{"questions": []}', 4)).toEqual([]);
  });
});

describe("parseFinding", () => {
  it("reads the answer and its sources, dropping sources without an address", () => {
    const finding = parseFinding(
      JSON.stringify({
        answer: "It is X [1].",
        sources: [{ url: "https://a.test/x", title: "A", quote: "X is" }, { title: "no url" }],
      }),
    );
    expect(finding.answer).toBe("It is X [1].");
    expect(finding.sources).toEqual([{ url: "https://a.test/x", title: "A", quote: "X is" }]);
  });
  it("keeps a free-text reply as the answer with the links it holds", () => {
    const finding = parseFinding(
      "See https://a.test/x, and (https://b.test/y). Also https://a.test/x.",
    );
    expect(finding.answer).toContain("See https://a.test/x");
    expect(finding.sources.map((source) => source.url)).toEqual([
      "https://a.test/x",
      "https://b.test/y",
    ]);
  });
});
