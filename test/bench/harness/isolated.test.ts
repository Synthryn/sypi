import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BENCHMARK_TARGETS,
  REQUIRED_CHEAP_MODEL,
  assertCorpusUnchanged,
  archiveBenchmarkTrace,
  benchmarkSelections,
  caseOutcome,
  createBenchmarkReport,
  fingerprintCorpus,
  isolateCorpus,
  missingOwnerRunInputs,
  parseBenchmarkCallCount,
  parseBenchmarkTokenTrace,
  persistBenchmarkRun,
  readOwnerRunInputs,
  renderBenchmarkReport,
  runBenchmark,
  writeBenchmarkResults,
  type BenchmarkResult,
  type OwnerRunInputs,
} from "./isolated.ts";
import { readBenchmarkRun } from "../../../tooling/bench/benchmark-runs.ts";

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
    corpora: [
      { id: "js-service", path: "fixtures/js-service", tasks: ["create", "replace"] },
      { id: "py-pipeline", path: "fixtures/py-pipeline", tasks: ["patch", "remove"] },
    ],
    metric: "tokens",
    models: [
      { id: REQUIRED_CHEAP_MODEL, tier: "cheap" },
      { id: "provider/frontier", tier: "frontier" },
    ],
    repeats: 4,
    maxCostUsd: 1,
    caps: { maxCalls: 40, maxElapsedMs: 120_000 },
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
    SYPI_BENCH_CORPORA: JSON.stringify(fixture.corpora),
    SYPI_BENCH_METRIC: fixture.metric,
    SYPI_BENCH_MODELS: JSON.stringify(fixture.models),
    SYPI_BENCH_REPEATS: String(fixture.repeats),
    SYPI_BENCH_MAX_COST_USD: String(fixture.maxCostUsd),
    SYPI_BENCH_MAX_CALLS: String(fixture.caps.maxCalls),
    SYPI_BENCH_MAX_ELAPSED_MS: String(fixture.caps.maxElapsedMs),
    SYPI_BENCH_RESULTS_DIR: fixture.resultsDir,
    SYPI_BENCH_JARDOPI_COMMAND: JSON.stringify(fixture.commands.jardopi),
    SYPI_BENCH_PI_COMMAND: JSON.stringify(fixture.commands.pi),
    SYPI_BENCH_SYPI_COMMAND: JSON.stringify(fixture.commands.sypi),
  };
}

function resultsFor(
  fixture: OwnerRunInputs,
  outcome: (sample: number) => {
    readonly exitCode: number;
    readonly elapsedMs: number;
    readonly calls: number;
    readonly outcome: "complete" | "exhausted-calls" | "exhausted-time";
  } = () => ({
    exitCode: 0,
    elapsedMs: 12,
    calls: 1,
    outcome: "complete",
  }),
): BenchmarkResult[] {
  return benchmarkSelections(fixture).map((selection) => ({
    selection,
    ...outcome(selection.sample),
    stdout: `raw ${selection.target}`,
    stderr: "",
  }));
}

describe("isolated benchmark harness", () => {
  it("materializes a disposable corpus copy and detects source mutation", () => {
    const corpus = mkdtempSync(join(tmpdir(), "sypi-edit-bench-corpus-"));
    roots.push(corpus);
    writeFileSync(join(corpus, "fixture.ts"), "export const value = 1;\n");
    const isolated = isolateCorpus(corpus);
    try {
      writeFileSync(join(isolated.workdir, "fixture.ts"), "export const value = 2;\n");
      expect(readFileSync(join(corpus, "fixture.ts"), "utf8")).toContain("= 1");
      expect(fingerprintCorpus(corpus)).toBe(isolated.sourceFingerprint);
      expect(() => assertCorpusUnchanged(corpus, isolated.sourceFingerprint)).not.toThrow();
      writeFileSync(join(corpus, "fixture.ts"), "export const value = 3;\n");
      expect(() => assertCorpusUnchanged(corpus, isolated.sourceFingerprint)).toThrow(
        "benchmark corpus changed during run",
      );
    } finally {
      isolated.dispose();
    }
  });

  it("reports call and wall-time exhaustion deterministically", () => {
    const caps = { maxCalls: 40, maxElapsedMs: 120_000 };
    expect(caseOutcome(40, 120_000, caps)).toBe("complete");
    expect(caseOutcome(41, 1, caps)).toBe("exhausted-calls");
    expect(caseOutcome(1, 120_001, caps)).toBe("exhausted-time");
    expect(() => caseOutcome(-1, 1, caps)).toThrow("invalid benchmark case metrics");
  });
  it("allows only the deterministic edit fixture check in tracked package scripts", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      readonly scripts: Readonly<Record<string, string>>;
    };

    expect(manifest.scripts["bench:edit"]).toBe("vitest run --config vitest.benchmark.config.ts");
    expect(
      Object.values(manifest.scripts).some((script) => /isolated\.ts\s+--run/u.test(script)),
    ).toBe(false);
  });

  it("keeps required comparison targets in a stable roster", () => {
    expect(BENCHMARK_TARGETS).toEqual(["jardopi", "pi", "sypi"]);
  });

  it("blocks before execution until owner provides every live-run input", () => {
    expect(missingOwnerRunInputs({})).toEqual([
      "SYPI_BENCH_RUN_ID",
      "SYPI_BENCH_CORPORA",
      "SYPI_BENCH_METRIC",
      "SYPI_BENCH_MODELS",
      "SYPI_BENCH_REPEATS",
      "SYPI_BENCH_MAX_COST_USD",
      "SYPI_BENCH_MAX_CALLS",
      "SYPI_BENCH_MAX_ELAPSED_MS",
      "SYPI_BENCH_RESULTS_DIR",
      "SYPI_BENCH_JARDOPI_COMMAND",
      "SYPI_BENCH_PI_COMMAND",
      "SYPI_BENCH_SYPI_COMMAND",
    ]);
    expect(readOwnerRunInputs({ SYPI_BENCH_REPEATS: "0" })).toBeUndefined();
  });

  it("requires DeepSeek v4 Flash, a frontier model, caps, and more than three samples", () => {
    const valid = environment();
    expect(readOwnerRunInputs(valid)).toBeDefined();
    expect(readOwnerRunInputs({ ...valid, SYPI_BENCH_REPEATS: "3" })).toBeUndefined();
    expect(
      readOwnerRunInputs({
        ...valid,
        SYPI_BENCH_MODELS: JSON.stringify([{ id: "provider/frontier", tier: "frontier" }]),
      }),
    ).toBeUndefined();
    expect(
      readOwnerRunInputs({
        ...valid,
        SYPI_BENCH_MODELS: JSON.stringify([
          { id: REQUIRED_CHEAP_MODEL, tier: "cheap" },
          { id: "provider/other-cheap", tier: "cheap" },
          { id: "provider/frontier", tier: "frontier" },
        ]),
      }),
    ).toBeUndefined();
    expect(readOwnerRunInputs({ ...valid, SYPI_BENCH_MAX_CALLS: "1.5" })).toBeUndefined();
    expect(
      readOwnerRunInputs({
        ...valid,
        SYPI_BENCH_CORPORA: '[{"id":"one","path":"fixtures/one","tasks":["a","b","c","d"]}]',
      }),
    ).toBeUndefined();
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
    expect(parseBenchmarkCallCount('{"calls":40}')).toBe(40);
    expect(parseBenchmarkCallCount('{"calls":-1}')).toBeUndefined();
    expect(parseBenchmarkCallCount("raw provider response")).toBeUndefined();
  });

  it("runs injected commands in target order and writes raw durable evidence", () => {
    const fixture = inputs();
    const calls: string[] = [];
    const results = runBenchmark(fixture, (selection, command) => {
      calls.push(command[0]);
      return {
        exitCode: 0,
        elapsedMs: selection.sample + 10,
        calls: selection.sample,
        outcome: "complete",
        stdout: "raw provider response",
        stderr: "",
      };
    });

    expect(calls).toHaveLength(96);
    expect(calls.slice(0, 12)).toEqual([
      "jardopi",
      "jardopi",
      "jardopi",
      "jardopi",
      "pi",
      "pi",
      "pi",
      "pi",
      "sypi",
      "sypi",
      "sypi",
      "sypi",
    ]);
    const path = writeBenchmarkResults(fixture, results);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      inputs: fixture,
      results,
      report: createBenchmarkReport(fixture, results),
    });
  });

  it("reports deterministic per-cell confidence bounds and sample sizes", () => {
    const fixture = inputs();
    const results = resultsFor(fixture, (sample) => ({
      exitCode: 0,
      elapsedMs: 8 + sample * 2,
      calls: sample === 4 ? 41 : sample,
      outcome: sample === 4 ? "exhausted-calls" : "complete",
    }));

    const report = createBenchmarkReport(fixture, results);

    expect(report.design).toEqual({
      corpora: 2,
      tasks: 4,
      models: 2,
      repeats: 4,
      observations: 96,
    });
    expect(report.summaries).toHaveLength(24);
    expect(report.summaries[0]).toMatchObject({
      target: "jardopi",
      model: REQUIRED_CHEAP_MODEL,
      modelTier: "cheap",
      corpus: "js-service",
      task: "create",
      samples: 4,
      succeeded: 3,
      successRate: 0.75,
      meanElapsedMs: 13,
      meanCalls: 11.75,
      loopingExhaustions: 1,
      loopingRate: 0.25,
      timeExhaustions: 0,
    });
    expect(report.summaries[0]?.successInterval.low).toBeLessThan(0.75);
    expect(report.summaries[0]?.successInterval.high).toBeGreaterThan(0.75);
    expect(renderBenchmarkReport(report)).toContain("3/4 75.0%");
    expect(renderBenchmarkReport(report)).toContain("success (95% CI)");
    expect(renderBenchmarkReport(report)).toContain("loop/call-cap (95% CI)");
    expect(renderBenchmarkReport(report)).toContain("1/4 25.0%");
  });

  it("refuses missing or duplicate matrix observations", () => {
    const fixture = inputs();
    const results = resultsFor(fixture);
    expect(() => createBenchmarkReport(fixture, results.slice(1))).toThrow(
      "benchmark results do not contain every approved matrix sample",
    );
    expect(() =>
      createBenchmarkReport(fixture, [...results, results[0] as BenchmarkResult]),
    ).toThrow("benchmark results do not match the approved matrix");
    expect(() =>
      createBenchmarkReport(
        fixture,
        results.map((result, index) =>
          index === 0
            ? {
                selection: result.selection,
                exitCode: result.exitCode,
                elapsedMs: result.elapsedMs,
                stdout: result.stdout,
                stderr: result.stderr,
              }
            : result,
        ),
      ),
    ).toThrow("benchmark result is missing bounded call metrics");
  });

  it("archives every raw target trace with separated token classes", () => {
    const fixture = inputs();
    const state = mkdtempSync(join(tmpdir(), "sypi-isolated-trace-"));
    roots.push(state);
    const previousState = process.env["SYPI_CODING_AGENT_DIR"];
    process.env["SYPI_CODING_AGENT_DIR"] = state;
    try {
      const results = resultsFor(fixture).map((result) => ({
        ...result,
        trace: { prefix: 1, history: 2, retries: 3, cacheRead: 4 },
      }));

      const path = archiveBenchmarkTrace(fixture, results, "2026-08-02T12:00:00.000Z");

      expect(path).toBe(join(state, "benchmarks", "run-fixture-001.json"));
      expect(readBenchmarkRun(fixture.runId)).toMatchObject({
        subject: `tokens ${REQUIRED_CHEAP_MODEL}, provider/frontier`,
        tokens: { prefix: 96, history: 192, retries: 288, cacheRead: 384 },
        raw: { inputs: fixture, results, report: createBenchmarkReport(fixture, results) },
      });
    } finally {
      if (previousState === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = previousState;
    }
  });

  it("persists a complete raw trace before a failed run can stop report publication", () => {
    const fixture = inputs();
    const state = mkdtempSync(join(tmpdir(), "sypi-isolated-failed-trace-"));
    roots.push(state);
    const previousState = process.env["SYPI_CODING_AGENT_DIR"];
    process.env["SYPI_CODING_AGENT_DIR"] = state;
    try {
      const results = resultsFor(fixture).map((result, index) => ({
        ...result,
        ...(index === 0 ? { exitCode: 1, outcome: "exhausted-calls" as const } : {}),
        trace: { prefix: 1, history: 2, retries: 3, cacheRead: 4 },
      }));

      const persisted = persistBenchmarkRun(fixture, results, "2026-08-02T12:00:00.000Z");

      expect(readFileSync(persisted.resultsPath, "utf8")).toContain('"exitCode": 1');
      expect(readBenchmarkRun(fixture.runId)).toMatchObject({
        tokens: { prefix: 96, history: 192, retries: 288, cacheRead: 384 },
        raw: { results },
      });
    } finally {
      if (previousState === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = previousState;
    }
  });

  it("refuses an incomplete token trace before archiving", () => {
    const fixture = inputs();
    const results = resultsFor(fixture);

    expect(() => archiveBenchmarkTrace(fixture, results, "2026-08-02T12:00:00.000Z")).toThrow(
      "benchmark result is missing token classes",
    );
  });

  it("reads a complete owner plan without inheriting runner credentials", () => {
    const plan = readOwnerRunInputs(environment());
    expect(plan?.commands.pi).toEqual(["pi", "--benchmark"]);
    expect(plan?.repeats).toBe(4);
    expect(plan?.models).toEqual([
      { id: REQUIRED_CHEAP_MODEL, tier: "cheap" },
      { id: "provider/frontier", tier: "frontier" },
    ]);
    expect(plan?.caps).toEqual({ maxCalls: 40, maxElapsedMs: 120_000 });
  });
});
