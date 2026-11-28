import { afterEach, describe, expect, it } from "vitest";
import { Refusal, percent, rangeText, totals } from "../src/model.ts";
import { parseReport } from "../src/parse/index.ts";
import { Resolver } from "../src/paths.ts";
import { uncovered } from "../src/report.ts";
import { cleanup, first, fixture, project } from "./helpers.ts";

afterEach(cleanup);

const read = (name: string) => parseReport(fixture(name), new Resolver(project().root));

describe.each([
  ["lcov.info", "lcov"],
  ["cobertura.xml", "cobertura"],
  ["coverage-final.json", "istanbul"],
  ["cover.out", "go"],
  ["coveragepy.json", "coveragepy"],
])("%s", (name, format) => {
  it("is recognised by its content and says the same about both files", () => {
    const report = read(name);
    expect(report.format).toBe(format);
    const files = report.files.toSorted((a, b) => a.path.localeCompare(b.path));
    // Paths from another machine (or a module path) land on the workspace's files.
    expect(files.map((file) => file.path)).toEqual(["src/calc.ts", "src/util.ts"]);
    expect(files.map((file) => `${file.line.covered}/${file.line.total}`)).toEqual(["3/4", "1/3"]);
    expect(files.map((file) => uncovered(file).text)).toEqual(["7", "3-4"]);
    expect(percent(totals(files).line)).toBe("57.1");
  });
});

describe("branches and functions", () => {
  it("lcov counts BRDA branches taken and the FNF/FNH functions", () => {
    const { line, branch, fn } = totals(read("lcov.info").files);
    expect([branch.covered, branch.total, fn.covered, fn.total]).toEqual([1, 2, 3, 3]);
    expect(line.total).toBe(7);
  });
  it("cobertura reads condition-coverage once for a line the class and its method both list", () => {
    const { branch } = totals(read("cobertura.xml").files);
    expect([branch.covered, branch.total]).toEqual([1, 2]);
  });
  it("istanbul counts every branch arm and function; coverage.py reads branch totals", () => {
    const final = totals(read("coverage-final.json").files);
    expect([final.branch.covered, final.branch.total, final.fn.covered, final.fn.total]).toEqual([
      1, 2, 3, 3,
    ]);
    const py = totals(read("coveragepy.json").files);
    expect([py.branch.covered, py.branch.total]).toEqual([1, 2]);
  });
});

describe("shapes", () => {
  it("an istanbul json-summary holds totals but no lines", () => {
    const report = read("coverage-summary.json");
    expect(report.format).toBe("istanbul-summary");
    expect(report.files.map((file) => file.path).toSorted()).toEqual([
      "src/calc.ts",
      "src/util.ts",
    ]);
    expect(report.files.every((file) => file.lines.size === 0)).toBe(true);
    expect(percent(totals(report.files).line)).toBe("57.1");
    expect(uncovered(first(report.files)).known).toBe(false);
  });

  it("a line a covered and an uncovered Go block share counts as covered", () => {
    const text = "mode: count\nx/a.go:1.1,3.2 1 0\nx/a.go:3.5,4.2 1 7\n";
    const file = first(parseReport(text, new Resolver(project().root)).files);
    expect([...file.lines]).toEqual([
      [1, 0],
      [2, 0],
      [3, 7],
      [4, 7],
    ]);
  });

  it("a file listed twice in lcov adds its hits", () => {
    const text = "SF:a.ts\nDA:1,1\nDA:2,0\nend_of_record\nSF:a.ts\nDA:2,4\nend_of_record\n";
    const file = first(parseReport(text, new Resolver(project().root)).files);
    expect([...file.lines]).toEqual([
      [1, 1],
      [2, 4],
    ]);
  });

  it("a run of uncovered lines spans the lines the report does not instrument", () => {
    const text = "SF:a.ts\nDA:1,1\nDA:3,0\nDA:5,0\nDA:6,1\nDA:8,0\nend_of_record\n";
    const file = first(parseReport(text, new Resolver(project().root)).files);
    expect(rangeText(uncovered(file).ranges)).toBe("3-5, 8");
  });

  it.each([
    ["", /Not a known coverage report/u],
    ["hello world", /Not a known coverage report/u],
    ["{ not json", /does not parse/u],
    ['{"a": 1}', /Not a known coverage report/u],
    ["<html></html>", /not a Cobertura/u],
    ["mode: set\n", /names no files/u],
  ])("refuses %j", (text, why) => {
    expect(() => parseReport(text, new Resolver(project().root))).toThrow(Refusal);
    expect(() => parseReport(text, new Resolver(project().root))).toThrow(why);
  });
});

describe("paths", () => {
  it("keeps a name no workspace file matches, and finds files from an absolute path inside the workspace", () => {
    const box = project();
    const resolver = new Resolver(box.root);
    expect(resolver.resolve("./nowhere/x.ts")).toBe("nowhere/x.ts");
    expect(resolver.resolve(`${box.root}/src/calc.ts`)).toBe("src/calc.ts");
    expect(resolver.resolve("C:\\build\\src\\calc.ts")).toBe("src/calc.ts");
    expect(resolver.resolve("calc.ts", ["src"])).toBe("src/calc.ts");
  });
});
