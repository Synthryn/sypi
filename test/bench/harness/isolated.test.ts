import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BENCHMARK_TARGETS,
  archiveBenchmarkTrace,
  missingOwnerRunInputs,
  parseBenchmarkTokenTrace,
  readOwnerRunInputs,
  runBenchmark,
  writeBenchmarkResults,
  type BenchmarkResult,
  type OwnerRunInputs,
} from "./isolated.ts";
import { readBenchmarkRun } from "../../../core/benchmark-runs.ts";

const roots: string[] = [];
const ROOT = join(fileURLToPath(new URL("../../..", import.meta.url)));

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function inputs(): OwnerRunInputs {
  const resultsDir = mkdtempSync(join(tmpdir(), "sypi-isolated-benchmark-"));
  roots.push(resultsDir);
  return {
    runId: "fixture-001",
    corpus: "fixtures/edit.json",
    metric: "tokens",
    model: "provider/model",
    repeats: 2,
    maxCostUsd: 1,
    resultsDir,
    commands: {
      jardopi: ["jardopi", "--benchmark"],
      pi: ["pi", "--benchmark"],
      sypi: ["sypi", "--benchmark"],
    },
  };
}

function environment(): NodeJS.ProcessEnv {
  const fixture = inputs();
  return {
    SYPI_BENCH_RUN_ID: fixture.runId,
    SYPI_BENCH_CORPUS: fixture.corpus,
    SYPI_BENCH_METRIC: fixture.metric,
    SYPI_BENCH_MODEL: fixture.model,
    SYPI_BENCH_REPEATS: String(fixture.repeats),
    SYPI_BENCH_MAX_COST_USD: String(fixture.maxCostUsd),
    SYPI_BENCH_RESULTS_DIR: fixture.resultsDir,
    SYPI_BENCH_JARDOPI_COMMAND: JSON.stringify(fixture.commands.jardopi),
    SYPI_BENCH_PI_COMMAND: JSON.stringify(fixture.commands.pi),
    SYPI_BENCH_SYPI_COMMAND: JSON.stringify(fixture.commands.sypi),
  };
}

describe("isolated benchmark harness", () => {
  it("keeps benchmark execution out of tracked package scripts", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      readonly scripts: Readonly<Record<string, string>>;
    };

    expect(Object.keys(manifest.scripts).filter((name) => name.includes("bench"))).toEqual([]);
  });

  it("keeps required comparison targets in a stable roster", () => {
    expect(BENCHMARK_TARGETS).toEqual(["jardopi", "pi", "sypi"]);
  });

  it("blocks before execution until owner provides every live-run input", () => {
    expect(missingOwnerRunInputs({})).toEqual([
      "SYPI_BENCH_RUN_ID",
      "SYPI_BENCH_CORPUS",
      "SYPI_BENCH_METRIC",
      "SYPI_BENCH_MODEL",
      "SYPI_BENCH_REPEATS",
      "SYPI_BENCH_MAX_COST_USD",
      "SYPI_BENCH_RESULTS_DIR",
      "SYPI_BENCH_JARDOPI_COMMAND",
      "SYPI_BENCH_PI_COMMAND",
      "SYPI_BENCH_SYPI_COMMAND",
    ]);
    expect(readOwnerRunInputs({ SYPI_BENCH_REPEATS: "0" })).toBeUndefined();
  });

  it("accepts only complete non-negative token traces", () => {
    expect(parseBenchmarkTokenTrace('{"prefix":1,"history":2,"retries":3,"cacheRead":4}')).toEqual({
      prefix: 1,
      history: 2,
      retries: 3,
      cacheRead: 4,
    });
    expect(parseBenchmarkTokenTrace('{"prefix":1,"history":2,"retries":3}')).toBeUndefined();
    expect(
      parseBenchmarkTokenTrace('{"prefix":-1,"history":2,"retries":3,"cacheRead":4}'),
    ).toBeUndefined();
    expect(parseBenchmarkTokenTrace("raw provider response")).toBeUndefined();
  });

  it("runs injected commands in target order and writes raw durable evidence", () => {
    const fixture = inputs();
    const calls: string[] = [];
    const result: BenchmarkResult = {
      target: "sypi",
      exitCode: 0,
      elapsedMs: 12,
      stdout: "raw provider response",
      stderr: "",
    };
    const results = runBenchmark(fixture, (target, command) => {
      calls.push(command[0]);
      return { ...result, target };
    });

    expect(calls).toEqual(["jardopi", "pi", "sypi", "jardopi", "pi", "sypi"]);
    const path = writeBenchmarkResults(fixture, results);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ inputs: fixture, results });
  });

  it("archives every raw target trace with separated token classes", () => {
    const fixture = { ...inputs(), repeats: 1 };
    const state = mkdtempSync(join(tmpdir(), "sypi-isolated-trace-"));
    roots.push(state);
    const previousState = process.env["SYPI_CODING_AGENT_DIR"];
    process.env["SYPI_CODING_AGENT_DIR"] = state;
    try {
      const results: readonly BenchmarkResult[] = BENCHMARK_TARGETS.map((target, index) => ({
        target,
        exitCode: 0,
        elapsedMs: index + 1,
        stdout: `raw ${target}`,
        stderr: "",
        trace: { prefix: index + 1, history: 2, retries: 3, cacheRead: 4 },
      }));

      const path = archiveBenchmarkTrace(fixture, results, "2026-08-02T12:00:00.000Z");

      expect(path).toBe(join(state, "benchmarks", "run-fixture-001.json"));
      expect(readBenchmarkRun(fixture.runId)).toMatchObject({
        subject: "tokens provider/model",
        tokens: { prefix: 6, history: 6, retries: 9, cacheRead: 12 },
        raw: { inputs: fixture, results },
      });
    } finally {
      if (previousState === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = previousState;
    }
  });

  it("refuses an incomplete token trace before archiving", () => {
    const fixture = { ...inputs(), repeats: 1 };
    const results: readonly BenchmarkResult[] = BENCHMARK_TARGETS.map((target) => ({
      target,
      exitCode: 0,
      elapsedMs: 1,
      stdout: "raw",
      stderr: "",
    }));

    expect(() => archiveBenchmarkTrace(fixture, results, "2026-08-02T12:00:00.000Z")).toThrow(
      "benchmark result is missing token classes",
    );
  });

  it("reads a complete owner plan without inheriting runner credentials", () => {
    const plan = readOwnerRunInputs(environment());
    expect(plan?.commands.pi).toEqual(["pi", "--benchmark"]);
    expect(plan?.repeats).toBe(2);
  });
});
