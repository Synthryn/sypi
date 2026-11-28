import { afterEach, expect, it } from "vitest";
import { app, cleanup, project, repository } from "./helpers.ts";

afterEach(cleanup);

it("coverage.report gives totals and the files with the most uncovered lines, each with its ranges", async () => {
  const box = app(project());
  const out = await box.call("coverage.report", { diff: false });
  expect(out).toMatchObject({
    status: "ok",
    report: "coverage/lcov.info",
    format: "lcov",
    percent: "57.1",
    linesTotal: 7,
    linesCovered: 4,
    branchesTotal: 2,
    branchesCovered: 1,
    functionsTotal: 3,
    files: 2,
  });
  expect(out.rows).toEqual([
    ["src/util.ts", "1/3", "33.3", "3-4"],
    ["src/calc.ts", "3/4", "75.0", "7"],
  ]);
  expect(out.text).toContain("src/util.ts  33.3% (1/3)  uncovered 3-4");
  expect(out.text).toContain("Files, most uncovered lines first:");
});

it("sort and limit change which files come back, and path names a report outside the usual places", async () => {
  const p = project({ "coverage/lcov.info": "lcov.info", "build/cov.json": "coveragepy.json" });
  const box = app(p);
  expect(
    (await box.call("coverage.report", { sort: "path", diff: false })).rows.map((r) => r[0]),
  ).toEqual(["src/calc.ts", "src/util.ts"]);
  expect(
    (await box.call("coverage.report", { sort: "percent", limit: 1, diff: false })).rows,
  ).toHaveLength(1);
  const named = await box.call("coverage.report", { path: "build/cov.json", diff: false });
  expect([named.report, named.format]).toEqual(["build/cov.json", "coveragepy"]);
});

it("the newest report wins, and a totals-only summary only when nothing else exists", async () => {
  const p = project({
    "coverage/coverage-summary.json": "coverage-summary.json",
    "coverage/coverage-final.json": "coverage-final.json",
  });
  expect((await app(p).call("coverage.report", { diff: false })).format).toBe("istanbul");
  const only = project({ "coverage/coverage-summary.json": "coverage-summary.json" });
  expect((await app(only).call("coverage.report", { diff: false })).format).toBe(
    "istanbul-summary",
  );
});

it("diff coverage names the base, the share of changed lines that ran and the lines that did not", async () => {
  const p = project();
  repository(p, (b) =>
    b.write("src/calc.ts", b.git("show", "HEAD:src/calc.ts").replace("zero", "no")),
  );
  const out = await app(p).call("coverage.report", { diff: true });
  expect([out.diffBase, out.diffPercent]).toEqual(["main", "0.0"]);
  expect(out.text).toContain("Diff coverage against main: 0.0% (0/1) of the changed lines ran");
  expect(out.text).toContain("src/calc.ts  0.0% (0/1)  uncovered 7");
});

it("diff coverage that cannot be worked out is a line of the result, not a failure", async () => {
  const out = await app(project()).call("coverage.report", { diff: true });
  expect(out.status).toBe("ok");
  expect(out.text).toContain("Diff coverage unavailable: The workspace is not a git checkout");
  expect(out.diffPercent).toBe("");
});

it("refusals travel as results: no report, a path outside the workspace, bad arguments, turned off", async () => {
  const none = app(project({}));
  expect(await none.call("coverage.report")).toMatchObject({ status: "refused", refused: true });
  expect((await none.call("coverage.report")).summary).toContain("No coverage report found");
  const box = app(project());
  expect((await box.call("coverage.report", { path: "../../etc/passwd" })).summary).toContain(
    "not a file inside the workspace",
  );
  expect((await box.call("coverage.report", { sort: "size" })).summary).toContain(
    "sort must be one of",
  );
  expect((await box.call("coverage.report", { limit: 0 })).summary).toContain(
    "limit must be a whole number",
  );
  expect((await box.call("coverage.report", { surprise: 1 })).summary).toContain(
    "Unknown argument surprise",
  );
  box.setConfig({ enabled: false });
  expect((await box.call("coverage.report")).summary).toContain("turned off");
});

it("coverage.uncovered lists the ranges and the source around them with each missed line marked", async () => {
  const out = await app(project()).call("coverage.uncovered", { file: "src/calc.ts" });
  expect(out.ranges).toEqual(["7"]);
  expect(out.summary).toContain("1 line did not run: 7");
  expect(out.text.split("\n").slice(1)).toEqual([
    " 5   export function div(a: number, b: number) {",
    " 6     if (b === 0) {",
    ' 7 !     throw new Error("zero");',
    " 8     }",
    " 9     return a / b;",
  ]);
  const wide = await app(project()).call("coverage.uncovered", { file: "util.ts", context: 0 });
  expect(wide.ranges).toEqual(["3-4"]);
  expect(wide.text.split("\n").slice(1)).toEqual([
    "3 !   if (n > 10) return 10;",
    "4 !   return n;",
  ]);
});

it("the marks, the context and the range limit follow the settings", async () => {
  const box = app(project(), {
    uncoveredMark: ">>",
    coveredMark: "·",
    contextLines: 0,
    rangeLimit: 1,
  });
  const out = await box.call("coverage.uncovered", { file: "util.ts" });
  expect(out.text).toContain("3 >>   if (n > 10)");
  const many = project({
    "coverage/lcov.info": "lcov.info",
  });
  many.write(
    "coverage/lcov.info",
    "SF:src/calc.ts\nDA:2,0\nDA:3,1\nDA:6,0\nDA:7,1\nDA:9,0\nend_of_record\n",
  );
  const listed = app(many, { rangeLimit: 2, coveredMark: "·" });
  const result = await listed.call("coverage.uncovered", { file: "calc.ts", context: 1 });
  expect(result.ranges).toEqual(["2", "6"]);
  expect(result.truncated).toBe(true);
  expect(result.text).toContain("3 · }");
});

it("a file the report does not know, an ambiguous name and a totals-only report are explained", async () => {
  const box = app(project());
  expect((await box.call("coverage.uncovered", { file: "src/other.ts" })).summary).toContain(
    "is not in the report (2 files)",
  );
  expect((await box.call("coverage.uncovered", { file: "src" })).summary).toContain(
    "matches 2 files",
  );
  expect((await box.call("coverage.uncovered", {})).summary).toContain("file is required");
  const summary = app(project({ "coverage/coverage-summary.json": "coverage-summary.json" }));
  expect((await summary.call("coverage.uncovered", { file: "calc.ts" })).summary).toContain(
    "holds totals only",
  );
});

it("a fully covered file says so", async () => {
  const p = project();
  p.write("coverage/lcov.info", "SF:src/calc.ts\nDA:2,1\nDA:6,1\nend_of_record\n");
  const out = await app(p).call("coverage.uncovered", { file: "calc.ts" });
  expect(out.ranges).toEqual([]);
  expect(out.summary).toContain("Every measured line ran.");
});
