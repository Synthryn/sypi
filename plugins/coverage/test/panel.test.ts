import { chmodSync } from "node:fs";
import { afterEach, expect, it, onTestFinished } from "vitest";
import { app, cleanup, fakeCommand, project, repository } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

it("/coverage shows the totals as bars, the badges and the files with most uncovered lines first", async () => {
  const box = app(project());
  await box.command();
  expect(box.badges()).toEqual(
    expect.arrayContaining(["▲ 57.1%", "coverage/lcov.info", "lcov", "2 files"]),
  );
  expect(box.bars()).toEqual([
    "Lines 57.1% (4/7)|4/7",
    "Branches 50.0% (1/2)|1/2",
    "Functions 100.0% (3/3)|3/3",
  ]);
  expect(box.tableRows()).toEqual([
    ["src/util.ts", "1/3", "✗ 33.3%", "2"],
    ["src/calc.ts", "3/4", "▲ 75.0%", "1"],
  ]);
  expect(box.buttons()).toEqual(
    expect.arrayContaining([
      "refresh",
      "sort:uncovered",
      "sort:percent",
      "sort:path",
      "diff:toggle",
      "pick:0",
      "pick:1",
    ]),
  );
  expect(box.buttons()).not.toContain("run");
});

it("the sort buttons reorder the table and the order survives a refresh", async () => {
  const box = app(project());
  await box.command();
  await box.press("sort:path");
  expect(box.tableRows().map((row) => row[0])).toEqual(["src/calc.ts", "src/util.ts"]);
  await box.press("refresh");
  expect(box.tableRows().map((row) => row[0])).toEqual(["src/calc.ts", "src/util.ts"]);
  await box.press("sort:percent");
  expect(box.tableRows().map((row) => row[0])).toEqual(["src/util.ts", "src/calc.ts"]);
});

it("pressing a file shows its uncovered lines as code with a mark, an ask button and the editor button", async () => {
  const box = app(project());
  await box.command();
  await box.press("pick:1");
  expect(box.code()[0]).toContain(' 7 !     throw new Error("zero");');
  expect(box.buttons()).toEqual(
    expect.arrayContaining([
      "client:insert:Write tests that cover lines 7 of src/calc.ts (75.0% covered now).",
      "client:edit:src/calc.ts",
      "client:copy:src/calc.ts",
    ]),
  );
  expect(box.texts().join("\n")).toContain("Did not run: 7");
  await box.press("pick:1");
  expect(box.code()).toEqual([]);
});

it("/coverage <file> opens that file; an unknown file is a notice, not a failure", async () => {
  const box = app(project());
  await box.command("util.ts");
  expect(box.code()[0]).toContain("3 !");
  await box.command("nothing.ts");
  expect(box.texts().join("\n")).toContain("nothing.ts is not in the report");
});

it("the glyphs, thresholds, marks, bar label, ask template and row count are settings", async () => {
  const box = app(project());
  await box.command();
  box.setConfig({
    goodPercent: 70,
    warnPercent: 30,
    goodGlyph: "OK",
    badGlyph: "NO",
    okGlyph: "~",
  });
  await box.press("refresh");
  expect(box.tableRows().map((row) => row[2])).toEqual(["~ 33.3%", "OK 75.0%"]);
  expect(box.badges()).toContain("~ 57.1%");
  box.setConfig({
    barLabel: "{name}: {covered} of {total}",
    askTemplate: "Cover {file} ({count} missed): {ranges}",
    uncoveredMark: "X",
    panelFiles: 1,
  });
  await box.press("pick:0");
  expect(box.bars()[0]).toBe("Lines: 4 of 7|4/7");
  expect(box.tableRows()).toHaveLength(1);
  expect(box.texts().join("\n")).toContain("1 more files: raise panelFiles");
  expect(box.buttons()).toContain("client:insert:Cover src/util.ts (2 missed): 3-4");
  expect(box.code()[0]).toContain("3 X");
});

it("a client that draws no bars, tables or code still gets the same content as text", async () => {
  const box = app(project(), {}, { drawn: false });
  await box.command();
  await box.press("pick:0");
  const text = box.texts().join("\n");
  expect(text).toContain("Lines 57.1% (4/7)");
  expect(text).toContain("src/util.ts");
  expect(text).toContain("3 !");
  expect(box.bars()).toEqual([]);
});

it("diff coverage is a section of changed files that the toggle turns off and on", async () => {
  const p = project();
  repository(p, (b) =>
    b.write("src/calc.ts", b.git("show", "HEAD:src/calc.ts").replace("zero", "no")),
  );
  const box = app(p);
  await box.command();
  expect(box.bars()).toContain("Changed lines 0.0% (0/1)|0/1");
  expect(box.tableRows("diff:table")).toEqual([["src/calc.ts", "0/1", "✗ 0.0%", "7"]]);
  await box.press("diff:toggle");
  expect(box.tableRows("diff:table")).toEqual([]);
  expect(box.bars()).toHaveLength(3);
  await box.press("diff:toggle");
  expect(box.tableRows("diff:table")).toHaveLength(1);
  box.setConfig({ diff: false });
  const plain = app(p, { diff: false });
  await plain.command();
  expect(plain.tableRows("diff:table")).toEqual([]);
});

it("without a report the panel says where reports are looked for, and Run appears once a command is set", async () => {
  const box = app(project({}));
  await box.command();
  expect(box.texts().join("\n")).toContain("No coverage report found");
  expect(box.buttons()).toEqual(["refresh"]);
  box.setConfig({ command: ["make-coverage"] });
  await box.press("refresh");
  expect(box.buttons()).toEqual(["run", "refresh"]);
});

it("Run starts the command as a host job, and the new report shows after Refresh", async () => {
  const p = project({});
  const program = fakeCommand(p);
  const box = app(p, { command: [program] });
  await box.command("run");
  expect(box.effects.find((effect) => effect.kind === "job.register")).toMatchObject({
    stoppable: true,
  });
  await eventually(() => expect(box.jobs.last?.status === "exited").toBe(true));
  await eventually(() =>
    expect(box.reports.some((report) => report.status === "exited")).toBe(true),
  );
  expect(box.reports.map((report) => report.append ?? "").join("")).toContain("wrote coverage");
  await box.press("refresh");
  expect(box.bars()[0]).toBe("Lines 57.1% (4/7)|4/7");
  expect(box.texts().join("\n")).toContain("The coverage command finished.");
});

it("a failing command shows its exit code and last output in the panel; a second run waits for the first", async () => {
  const p = project({});
  p.write("bin/fail", "#!/bin/sh\necho 'boom: tests broke'\nexit 3\n");
  const box = app(p, { command: ["./bin/fail"] });
  chmodSync(`${p.root}/bin/fail`, 0o755);
  await box.press("run");
  await eventually(() => expect(box.jobs.last?.status === "exited").toBe(true));
  await box.press("refresh");
  expect(box.texts().join("\n")).toContain("exited with code 3");
  expect(box.texts().join("\n")).toContain("boom: tests broke");
  const slow = project({});
  // Sleeps far past the test: only the stop below ends it, however late the second press lands.
  const sleepy = fakeCommand(slow, "slow", 600);
  const second = app(slow, { command: [sleepy] });
  onTestFinished(() => second.jobs.shutdown());
  await second.press("run");
  await second.press("run");
  expect(second.texts().join("\n")).toContain("already running");
  expect(second.jobs.stop(second.jobs.last?.id ?? "")).toBe(true);
  await eventually(() => expect(second.jobs.last?.status === "cancelled").toBe(true));
});

it("a host that refuses the job stops the process; a missing command or program says what to set", async () => {
  const p = project({});
  const program = fakeCommand(p);
  const refused = app(p, { command: [program] }, { refuseJobs: true });
  await refused.press("run");
  expect(refused.texts().join("\n")).toContain("did not accept the command as a job");
  expect(refused.jobs.last).toBeUndefined();
  const none = app(project({}), {});
  await none.command("run");
  expect(none.texts().join("\n")).toContain("No coverage command is set");
  const lost = app(project({}), { command: ["no-such-program-xyz"] });
  await lost.command("run");
  expect(lost.texts().join("\n")).toContain("no-such-program-xyz was not found");
});

it("/coverage report <path> reads that file; a bad path is a notice", async () => {
  const p = project({ "coverage/lcov.info": "lcov.info", "out/cov.json": "coveragepy.json" });
  const box = app(p);
  await box.command("report out/cov.json");
  expect(box.badges()).toContain("coveragepy");
  await box.command("report nope.json");
  expect(box.texts().join("\n")).toContain("not a file inside the workspace");
});

it("a report of many files with long paths shrinks the table to fit one host frame", async () => {
  const p = project({});
  const lines = Array.from(
    { length: 300 },
    (_, at) => `SF:src/${"deep/".repeat(12)}file-${at}.ts\nDA:1,0\nDA:2,1\nend_of_record\n`,
  );
  p.write("coverage/lcov.info", lines.join(""));
  const box = app(p, { panelFiles: 60, panelPicks: 12 });
  await box.command();
  expect(box.tableRows().length).toBeGreaterThan(0);
  expect(Buffer.byteLength(JSON.stringify(box.latest()))).toBeLessThanOrEqual(56_000);
});
