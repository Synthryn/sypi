import { describe, expect, it } from "vitest";
import { compilePatterns } from "../../../../packages/runtime/src/redaction/patterns.ts";

describe("compilePatterns", () => {
  it("refuses patterns that backtrack catastrophically and keeps ordinary ones", () => {
    const risky = ["(a+)+$", "(\\w*\\s?)*x", "(?:ab+){2,}", "(x)\\1", "((ab)*c)+"];
    const safe = [
      "tok_[a-z0-9]{12}",
      "(?:ghp|gho)_[A-Za-z0-9]{36}",
      "[(+*]secret",
      "(?<k>key)=\\w+",
    ];
    const { patterns, invalid } = compilePatterns([...risky, ...safe]);
    expect(invalid).toEqual(risky);
    expect(patterns.map((pattern) => pattern.pattern.source)).toEqual(safe);
  });

  it("a refused pattern cannot stall redaction of a long adversarial line", () => {
    const { patterns } = compilePatterns(["(a+)+$", "tok_[a-z]{4}"]);
    const started = performance.now();
    const line = `${"a".repeat(40)}! tok_abcd`;
    const masked = patterns.reduce((text, { pattern }) => text.replace(pattern, "***"), line);
    expect(masked.endsWith("***")).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
