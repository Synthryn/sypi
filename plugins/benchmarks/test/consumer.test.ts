import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { app, call, cleanup, project, runner } from "./helpers.ts";
import { GO, HYPERFINE, PYTEST } from "./fixtures.ts";

afterEach(cleanup);

const column = (rows: readonly (readonly string[])[], at: number) => rows.map((row) => row[at]);

describe("bench.run", () => {
  it("runs the configured command into a table of mean, spread and ops/s", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    const result = await call(box, "bench.run", {});
    expect(result).toMatchObject({ ok: true, suite: "custom", exitCode: 0, regressions: 0 });
    expect(result.columns).toEqual(["Benchmark", "Mean", "StdDev", "ops/s"]);
    expect(result.rows).toEqual([
      ["parse", "1.00 ms", "50.0 µs", "1.00k"],
      ["render", "2.00 ms", "-", "500"],
    ]);
    expect(result.output).toContain("warming up");
  });

  it("saves a baseline, then flags a slower run as a regression and a faster one as an improvement", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    expect((await call(box, "bench.run", { saveAs: "main" })).saved).toBe("main");
    writeFileSync(join(p.workspace, "scale.txt"), "1.2");
    const slower = await call(box, "bench.run", { baseline: "main" });
    expect(slower).toMatchObject({ ok: true, baseline: "main", regressions: 2, improvements: 0 });
    expect(column(slower.rows, 5)).toEqual(["+20.0%", "+20.0%"]);
    expect(column(slower.rows, 6)).toEqual(["▲ slower", "▲ slower"]);
    expect(slower.summary).toContain("2 slower (parse +20.0%, render +20.0%)");
    writeFileSync(join(p.workspace, "scale.txt"), "0.5");
    const faster = await call(box, "bench.run", { baseline: "main" });
    expect(faster).toMatchObject({ regressions: 0, improvements: 2 });
    expect(faster.rows[0]?.[5]).toBe("-50.0%");
  });

  it("follows the threshold setting: the same run is a regression at 5% but not at 30%", async () => {
    const p = project();
    await call(app(p.workspace, p.data, { command: p.command }), "bench.run", { saveAs: "main" });
    writeFileSync(join(p.workspace, "scale.txt"), "1.2");
    const strict = app(p.workspace, p.data, { command: p.command, thresholdPercent: 5 });
    const loose = app(p.workspace, p.data, { command: p.command, thresholdPercent: 30 });
    expect((await call(strict, "bench.run", { baseline: "main" })).regressions).toBe(2);
    const calm = await call(loose, "bench.run", { baseline: "main" });
    expect(calm).toMatchObject({ regressions: 0, threshold: 30 });
    expect(column(calm.rows, 6)).toEqual(["same", "same"]);
  });

  it("lists regressions first and limits the rows to the maxRows setting", async () => {
    const p = project();
    await call(app(p.workspace, p.data, { command: p.command }), "bench.run", { saveAs: "main" });
    writeFileSync(
      join(p.workspace, "fake.js"),
      `console.log(JSON.stringify({ name: "parse", mean: 1, unit: "ms" }));\nconsole.log(JSON.stringify({ name: "render", mean: 5, unit: "ms" }));\n`,
    );
    const result = await call(
      app(p.workspace, p.data, { command: p.command, maxRows: 1 }),
      "bench.run",
      { baseline: "main" },
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.[0]).toBe("render");
    expect(result.rows[0]?.[6]).toBe("▲ slower");
  });

  it("writes the chart into the data folder, or none when the setting is off", async () => {
    const p = project();
    const on = await call(app(p.workspace, p.data, { command: p.command }), "bench.run", {});
    expect(on.paths[0]).toContain(join(p.data, "charts"));
    const off = await call(
      app(p.workspace, p.data, { command: p.command, chart: false }),
      "bench.run",
      {},
    );
    expect(off.paths).toEqual([]);
  });

  it("keeps only keepBaselines baselines, the oldest removed", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command, keepBaselines: 2 });
    for (const name of ["a", "b", "c"]) await call(box, "bench.run", { saveAs: name });
    expect(box.bench.baselines.names()).toEqual(["b", "c"]);
  });

  it("refuses a missing baseline, a bad name and an unknown suite as results", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    expect(await call(box, "bench.run", { baseline: "nope" })).toMatchObject({
      ok: false,
      summary: expect.stringContaining("No baseline named nope"),
    });
    expect((await call(box, "bench.run", { saveAs: "../x" })).summary).toContain("baseline name");
    expect((await call(box, "bench.run", { suite: "go" })).summary).toContain("Available: custom");
    expect((await call(box, "bench.run", { surprise: 1 })).summary).toBe("Invalid input");
  });

  it("says when there is nothing to run and when the plugin is off", async () => {
    const p = project();
    expect((await call(app(p.workspace, p.data), "bench.run", {})).summary).toContain(
      "No benchmarks found",
    );
    const off = await call(app(p.workspace, p.data, { enabled: false }), "bench.run", {});
    expect(off.summary).toContain("turned off");
  });

  it("reports a program that is not installed and output nothing understands", async () => {
    const p = project();
    const missing = await call(
      app(p.workspace, p.data, { command: "no-such-program-xyz" }),
      "bench.run",
      {},
    );
    expect(missing.summary).toContain("no-such-program-xyz is not installed");
    const lost = await call(
      app(p.workspace, p.data, {
        command: `${process.execPath} -e "console.log('hi'); process.exit(3)"`,
      }),
      "bench.run",
      {},
    );
    expect(lost).toMatchObject({ ok: false, exitCode: 3 });
    expect(lost.summary).toContain("exit 3");
    expect(lost.output).toContain("hi");
  });

  it("shows the run in the Jobs tray and reports how it ended", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    await call(box, "bench.run", {});
    expect(box.effects[0]).toMatchObject({ kind: "job.register", stoppable: true });
    expect(box.jobs.at(-1)).toMatchObject({ status: "exited", exitCode: 0 });
    const quiet = app(p.workspace, p.data, { command: p.command, hostJobs: false });
    await call(quiet, "bench.run", {});
    expect(quiet.effects).toEqual([]);
  });

  it("stops when the call is cancelled or the Jobs tray stops it, and past the time limit", async () => {
    const p = project();
    const config = { command: `${process.execPath} idle.js` };
    const box = app(p.workspace, p.data, config);
    const controller = new AbortController();
    const pending = call(box, "bench.run", {}, controller.signal);
    setTimeout(() => controller.abort(), 500);
    expect((await pending).summary).toContain("The run was stopped");
    expect(box.jobs.at(-1)?.status).toBe("cancelled");
    const tray = call(box, "bench.run", {});
    setTimeout(() => box.bench.stopFromHost("b2"), 500);
    expect((await tray).summary).toContain("The run was stopped");
    const late = await call(app(p.workspace, p.data, config), "bench.run", {}, undefined, 3000);
    expect(late.summary).toContain("past the time limit");
  });
});

describe("bench.compare", () => {
  it("sets the latest run against a baseline without running anything", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    await call(box, "bench.run", { saveAs: "main" });
    writeFileSync(join(p.workspace, "scale.txt"), "2");
    await call(box, "bench.run", {});
    const result = await call(box, "bench.compare", { baseline: "main" });
    expect(result).toMatchObject({ ok: true, regressions: 2, baseline: "main" });
    expect(column(result.rows, 5)).toEqual(["+100.0%", "+100.0%"]);
    expect(result.paths).toHaveLength(1);
  });

  it("compares two baselines, and says when there is no run to compare", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    expect((await call(box, "bench.compare", { baseline: "x" })).summary).toContain(
      "No baseline named x",
    );
    await call(box, "bench.run", { saveAs: "old" });
    expect(
      (
        await call(app(p.workspace, p.data, { command: p.command }), "bench.compare", {
          baseline: "old",
        })
      ).summary,
    ).toContain("Run a suite first");
    writeFileSync(join(p.workspace, "scale.txt"), "0.5");
    await call(box, "bench.run", { saveAs: "new" });
    const result = await call(box, "bench.compare", { baseline: "old", against: "new" });
    expect(result).toMatchObject({ improvements: 2, regressions: 0 });
  });

  it("marks benchmarks that are new or gone", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { command: p.command });
    await call(box, "bench.run", { saveAs: "main" });
    writeFileSync(
      join(p.workspace, "fake.js"),
      `console.log(JSON.stringify({ name: "other", mean: 1, unit: "ms" }));\n`,
    );
    const result = await call(box, "bench.run", { baseline: "main" });
    expect(result.rows.map((row) => [row[0], row[6]])).toEqual([
      ["other", "new"],
      ["parse", "removed"],
      ["render", "removed"],
    ]);
  });
});

const found = (p: ReturnType<typeof project>, config?: unknown) =>
  app(p.workspace, p.data).bench.suites(configuration(config));

describe("suites", () => {
  it("finds package.json bench scripts with the package manager of the lockfile", () => {
    const p = project();
    writeFileSync(
      join(p.workspace, "package.json"),
      JSON.stringify({ scripts: { bench: "x", "bench:fast": "y", test: "z" } }),
    );
    writeFileSync(join(p.workspace, "pnpm-lock.yaml"), "");
    expect(found(p).map((s) => [s.id, s.argv.join(" ")])).toEqual([
      ["script:bench", "pnpm run bench"],
      ["script:bench:fast", "pnpm run bench:fast"],
    ]);
  });

  it("finds cargo, go and pytest-benchmark projects, and hyperfine when it has commands and is installed", () => {
    const p = project();
    writeFileSync(join(p.workspace, "Cargo.toml"), "");
    writeFileSync(join(p.workspace, "go.mod"), "module x\n");
    writeFileSync(join(p.workspace, "requirements.txt"), "pytest-benchmark==4.0\n");
    expect(found(p).map((s) => s.id)).toEqual(["cargo", "go", "pytest"]);
    runner(p.bin, "hyperfine", HYPERFINE);
    const asked = { hyperfine: ["sleep 1"], path: [p.bin], command: p.command };
    expect(found(p, asked).map((s) => s.id)).toEqual([
      "custom",
      "cargo",
      "go",
      "pytest",
      "hyperfine",
    ]);
    expect(found(p, { path: [p.bin] }).map((s) => s.id)).not.toContain("hyperfine");
  });

  it("runs recorded go, pytest and hyperfine runners through their suites", async () => {
    const p = project();
    writeFileSync(join(p.workspace, "go.mod"), "module x\n");
    writeFileSync(join(p.workspace, "pyproject.toml"), 'dev = ["pytest-benchmark"]\n');
    runner(p.bin, "go", GO);
    runner(p.bin, "pytest", PYTEST);
    runner(p.bin, "hyperfine", HYPERFINE);
    const box = app(p.workspace, p.data, { path: [p.bin], hyperfine: ["true", "sleep 0.01"] });
    const names = async (suite: string) =>
      (await call(box, "bench.run", { suite })).rows.map((row) => row[0]);
    expect(await names("go")).toEqual(["BenchmarkSum", "BenchmarkSub/small"]);
    expect(await names("pytest")).toEqual(["test_fast[1-2]", "test_slow"]);
    expect(await names("hyperfine")).toEqual(["true", "sleep 0.01"]);
  });
});
