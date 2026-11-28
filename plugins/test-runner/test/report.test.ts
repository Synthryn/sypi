import { describe, expect, it } from "vitest";
import { comparisonOf, lineDiff } from "../src/compare.ts";
import { DEFAULTS } from "../src/config.ts";
import type { Run, TestCase } from "../src/model.ts";
import { card, summaryLine } from "../src/report.ts";

const test = (
  file: string,
  name: string,
  status: TestCase["status"],
  suite: string[] = [],
): TestCase => ({
  id: `${file}::${name}`,
  file,
  suite,
  name,
  status,
  durationMs: status === "skipped" ? undefined : 12.4,
  failure:
    status === "failed"
      ? { message: "no", details: "no", file, line: 3, expected: "a", actual: "b" }
      : undefined,
});
const run = (tests: TestCase[], over: Partial<Run> = {}): Run => ({
  framework: "vitest",
  scope: "all tests",
  command: "vitest run",
  trigger: "tool",
  startedAt: 0,
  durationMs: 1500,
  exitCode: tests.some((t) => t.status === "failed") ? 1 : 0,
  timedOut: false,
  cancelled: false,
  truncated: false,
  tests,
  errors: [],
  ...over,
});

describe("the result card", () => {
  it("is a tree: folders, the file with its counts, suites, then marked tests with times", () => {
    const result = card(
      run([
        test("src/a.test.ts", "adds", "passed", ["math"]),
        test("src/a.test.ts", "splits a/b paths", "failed", ["math", "paths"]),
        test("src/a.test.ts", "later", "skipped", ["math"]),
        test("src/b.test.ts", "ok", "passed"),
      ]),
      DEFAULTS,
    );
    expect((result["entries"] as { path: string }[]).map((e) => e.path)).toEqual([
      "src/a.test.ts  1 failed, 1 passed, 1 skipped/math/paths/✗ splits a∕b paths  12 ms",
      "src/a.test.ts  1 failed, 1 passed, 1 skipped/math/○ later",
      "src/b.test.ts  1 passed",
    ]);
    expect(result["summary"]).toBe("vitest: 2 passed, 1 failed, 1 skipped in 1.50 s");
    expect(result["meta"]).toMatchObject({
      framework: "vitest",
      scope: "all tests",
      duration: "1.50 s",
      exit: "1",
    });
  });

  it("says nothing ran, and reports problems of the run itself as errors", () => {
    expect(summaryLine(run([], { exitCode: 2 }))).toBe("vitest: no tests ran in 1.50 s");
    const broken = card(
      run([], { exitCode: 2, errors: ["src/x.test.ts: cannot find module"] }),
      DEFAULTS,
    );
    expect([broken["ok"], broken["text"]]).toEqual([false, "! src/x.test.ts: cannot find module"]);
  });

  it("stays inside one host frame for thousands of tests, failures first", () => {
    const many = Array.from({ length: 3000 }, (_, i) =>
      test(`t/file${i}.test.ts`, "x", i === 2999 ? "failed" : "passed"),
    );
    const result = card(run(many), { ...DEFAULTS, showPassed: true });
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(48_001);
    expect(result["truncated"]).toBe(true);
    expect((result["entries"] as { path: string }[])[0]?.path).toContain("file2999.test.ts");
    expect(result["count"]).toBe(3000);
  });
});

describe("expected against actual", () => {
  it("reads the sides in each library's words", () => {
    expect(comparisonOf("AssertionError: expected 'a' to be 'b' // Object.is equality")).toEqual({
      expected: "'b'",
      actual: "'a'",
    });
    expect(comparisonOf("expect(received).toBe(expected)\n\nExpected: 4\nReceived: 3")).toEqual({
      expected: "4",
      actual: "3",
    });
    expect(comparisonOf("assert 1 == 2")).toEqual({ expected: "2", actual: "1" });
    expect(comparisonOf("x_test.go:9: got -1, want 1")).toEqual({ expected: "1", actual: "-1" });
    expect(comparisonOf("Error Trace: a.go\nexpected: 5\nactual  : 6")).toEqual({
      expected: "5",
      actual: "6",
    });
    expect(comparisonOf("something else broke")).toBeUndefined();
  });

  it("marks only the lines that differ, with a little context", () => {
    expect(lineDiff("a\nb\nc\nd\ne\nf\ng", "a\nb\nc\nX\ne\nf\ng", 1)).toBe("  c\n- d\n+ X\n  e");
    expect(lineDiff("same", "same")).toBe("");
  });
});
