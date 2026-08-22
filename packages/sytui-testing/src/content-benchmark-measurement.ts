import { sha256Text } from "@sytui/spec";

import {
  DEDICATED_BENCHMARK_REVISION,
  DedicatedBenchmarkFailure,
  type DedicatedBenchmarkMeasurement,
  type DedicatedBenchmarkResult,
  type DedicatedEnvironment,
} from "./dedicated-benchmarks-types.ts";
import { emptyPhases, hashJson, withCaseEvidence } from "./dedicated-benchmarks-aggregation.ts";
import { runPublicContentBenchmark, type ContentBenchmarkExecution } from "./content-benchmark.ts";

export function runContentMeasurement(
  environment: DedicatedEnvironment,
  clock: (() => number) | undefined,
  limitation: string,
): DedicatedBenchmarkMeasurement {
  if (clock === undefined) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "content benchmark requires a deterministic clock outside a timing gate",
    );
  }
  let execution: ContentBenchmarkExecution;
  try {
    execution = runPublicContentBenchmark(clock);
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : "unknown content benchmark failure";
    throw new DedicatedBenchmarkFailure("SYTUI_P4_04_WORKLOAD_FAILED", `W06 failed: ${detail}`);
  }
  const phases = Object.freeze({ ...emptyPhases(), ...execution.phaseMicros });
  const correctnessHash = hashJson(execution.correctness);
  const result: DedicatedBenchmarkResult = Object.freeze({
    ...execution.counters,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:W06:${execution.variant}`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    correctnessHash,
    cpuMicros: 0,
    environmentId: environment.environmentId,
    maxMicros: 0,
    p50Micros: 0,
    p95Micros: 0,
    p99Micros: 0,
    rssBytes: 0,
    samples: 0,
    status: "unavailable",
    variant: execution.variant,
    workloadId: "W06",
  });
  return withCaseEvidence({
    counters: execution.counters,
    limitation,
    phases,
    result,
    samplesMicros: Object.freeze([]),
    timing: Object.freeze({
      claimed: false,
      source: "disabled" as const,
      status: "disabled" as const,
    }),
    variant: execution.variant,
    workloadId: "W06",
  });
}
