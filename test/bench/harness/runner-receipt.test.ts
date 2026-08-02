import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BENCHMARK_TARGETS,
  REQUIRED_CHEAP_MODEL,
  benchmarkSelections,
  type BenchmarkResult,
  type OwnerRunInputs,
} from "./isolated.ts";
import {
  captureBenchmarkRunnerReceipt,
  parseBenchmarkRunnerReceipt,
  verifyBenchmarkRunnerReceipt,
} from "./runner-receipt.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function corpus(id: string): string {
  const root = mkdtempSync(join(tmpdir(), `sypi-benchmark-${id}-`));
  roots.push(root);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "fixture.ts"), `export const fixture = "${id}";\n`);
  return root;
}

function fixture(): { readonly inputs: OwnerRunInputs; readonly results: BenchmarkResult[] } {
  const inputs: OwnerRunInputs = {
    runId: "runner-receipt-001",
    corpora: [
      { id: "js-service", path: corpus("js"), tasks: ["create", "replace"] },
      { id: "py-pipeline", path: corpus("py"), tasks: ["patch", "remove"] },
    ],
    metric: "tokens",
    models: [
      { id: REQUIRED_CHEAP_MODEL, tier: "cheap" },
      { id: "provider/frontier", tier: "frontier" },
    ],
    repeats: 4,
    maxCostUsd: 1,
    caps: { maxCalls: 40, maxElapsedMs: 120_000 },
    resultsDir: "/owner/local/results",
    commands: {
      jardopi: ["jardopi", "--benchmark"],
      pi: ["pi", "--benchmark"],
      sypi: ["sypi", "--benchmark"],
    },
  };
  const results = benchmarkSelections(inputs).map(
    (selection): BenchmarkResult => ({
      selection,
      exitCode: 0,
      elapsedMs: 10 + selection.sample,
      stdout: `owner-only raw output ${selection.target}`,
      stderr: "",
      trace: { prefix: 1, history: 2, retries: 3, cacheRead: 4 },
      calls: selection.sample,
      outcome: "complete",
    }),
  );
  return { inputs, results };
}

describe("benchmark runner receipt", () => {
  it("binds a complete three-target matrix without retaining owner-local content", () => {
    const { inputs, results } = fixture();
    const first = captureBenchmarkRunnerReceipt(inputs, results);
    const second = captureBenchmarkRunnerReceipt(inputs, results.toReversed());

    expect(first).toEqual(second);
    expect(first.targets).toEqual(BENCHMARK_TARGETS);
    expect(first.observations).toBe(96);
    expect(first.succeeded).toBe(96);
    expect(first.tokens).toEqual({ prefix: 96, history: 192, retries: 288, cacheRead: 384 });
    expect(parseBenchmarkRunnerReceipt(JSON.parse(JSON.stringify(first)))).toEqual(first);
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain("owner-only raw output");
    expect(serialized).not.toContain("--benchmark");
    expect(serialized).not.toContain("/owner/local/results");
  });

  it("verifies the receipt against the exact local results and corpus bytes", () => {
    const { inputs, results } = fixture();
    const receipt = captureBenchmarkRunnerReceipt(inputs, results);

    expect(verifyBenchmarkRunnerReceipt(inputs, results, receipt)).toEqual(receipt);
    const changed = results.map((result, index) =>
      index === 0 ? { ...result, stdout: "changed raw output" } : result,
    );
    expect(() => verifyBenchmarkRunnerReceipt(inputs, changed, receipt)).toThrow(
      "does not match local evidence",
    );
    writeFileSync(join(inputs.corpora[0]?.path ?? "", "src", "fixture.ts"), "changed\n");
    expect(() => verifyBenchmarkRunnerReceipt(inputs, results, receipt)).toThrow(
      "does not match local evidence",
    );
  });

  it("refuses incomplete token evidence and structurally invalid receipts", () => {
    const { inputs, results } = fixture();
    const incomplete = results.map((result, index) => {
      if (index !== 0) return result;
      const { trace, ...withoutTrace } = result;
      void trace;
      return withoutTrace;
    });
    expect(() => captureBenchmarkRunnerReceipt(inputs, incomplete)).toThrow(
      "result is missing token trace",
    );
    const receipt = captureBenchmarkRunnerReceipt(inputs, results);
    expect(() => parseBenchmarkRunnerReceipt({ ...receipt, succeeded: 97 })).toThrow(
      "successes exceed observations",
    );
    expect(() =>
      parseBenchmarkRunnerReceipt({
        ...receipt,
        corpusFingerprints: [receipt.corpusFingerprints[0], receipt.corpusFingerprints[0]],
      }),
    ).toThrow("duplicate corpus id");
  });
});
