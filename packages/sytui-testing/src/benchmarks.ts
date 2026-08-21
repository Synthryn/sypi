import { cpus, totalmem } from "node:os";
import { performance } from "node:perf_hooks";

import {
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type BenchmarkEnvironment,
  type BenchmarkResult,
  type ContractResult,
  type JsonValue,
} from "@sytui/spec";

import {
  addCounters,
  averageCounters,
  averagePhases,
  boundedCount,
  emptyCounters,
  emptyPhases,
  executeWorkload,
  hashJson,
  percentile,
  type WorkloadExecution,
} from "./benchmarks-workloads.ts";

export const BENCHMARK_REVISION = "0.1" as const;

export type TierAWorkload = "W00" | "W01" | "W02" | "W03" | "W04" | "W07" | "W08" | "W09";

export const TIER_A_WORKLOADS: readonly TierAWorkload[] = Object.freeze([
  "W00",
  "W01",
  "W02",
  "W03",
  "W04",
  "W07",
  "W08",
  "W09",
]);

export type BenchmarkPhase =
  | "admission"
  | "layout"
  | "unicode"
  | "composition"
  | "interaction"
  | "adapter";

export interface BenchmarkCounters {
  readonly nodesVisited: number;
  readonly cellsScanned: number;
  readonly queuePeak: number;
  readonly allocations: number;
  readonly bytes: number;
  readonly writeCalls: number;
  readonly changedCells: number;
}

export interface BenchmarkMeasurement {
  readonly workloadId: TierAWorkload;
  readonly variant: string;
  readonly result: BenchmarkResult;
  readonly phases: Readonly<Record<BenchmarkPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
}

export type BenchmarkRecord = BenchmarkResult;

export interface TierABenchmarkReport {
  readonly benchmarkRevision: typeof BENCHMARK_REVISION;
  readonly tier: "A";
  readonly environment: BenchmarkEnvironment;
  readonly dedicatedHost: false;
  readonly wallTimeBudgetsEnforced: false;
  readonly artifactHash: string;
  readonly correctnessHash: string;
  readonly measurements: readonly BenchmarkMeasurement[];
}

export interface BenchmarkEnvironmentOptions {
  readonly environmentId?: string;
  readonly os?: string;
  readonly architecture?: string;
  readonly cpu?: string;
  readonly memoryBytes?: number;
  readonly runtime?: string;
  readonly compiler?: string;
  readonly powerPolicy?: string;
  readonly routeHash?: string;
  readonly artifactHash?: string;
  readonly clock?: string;
}

export interface BenchmarkRunOptions {
  readonly workloads?: readonly TierAWorkload[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly environment?: BenchmarkEnvironmentOptions;
  readonly adapterProbe?: BenchmarkAdapterProbe;
  /**
   * Supplies monotonic microseconds for hermetic benchmark evidence. The
   * default is the process monotonic clock and is intended for diagnostics.
   */
  readonly nowMicros?: () => number;
  /**
   * Resource sampling is opt-in for deterministic runs. The default preserves
   * the diagnostic RSS and CPU counters used by the original Tier A harness.
   */
  readonly sampleResources?: boolean;
}

export interface BenchmarkAdapterResult {
  readonly correctness: JsonValue;
  readonly counters: BenchmarkCounters;
}

export type BenchmarkAdapterProbe = (nodeCount: number) => BenchmarkAdapterResult;

export class BenchmarkFailure extends Error {
  readonly code:
    | "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE"
    | "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH"
    | "SYTUI_BENCHMARK_INVALID_MEASUREMENT"
    | "SYTUI_BENCHMARK_WORKLOAD_FAILED";

  constructor(code: BenchmarkFailure["code"], message: string) {
    super(message);
    this.name = "BenchmarkFailure";
    this.code = code;
  }
}

const PHASES: readonly BenchmarkPhase[] = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
  "adapter",
]);

const ZERO_HASH = "0".repeat(64);

function wallClockMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1000));
}

export function createBenchmarkEnvironment(
  options: BenchmarkEnvironmentOptions = {},
): BenchmarkEnvironment {
  const cpu = cpus()[0]?.model ?? "unknown cpu";
  const nodeVersion = process.versions.node;
  const artifactHash = options.artifactHash ?? sha256Text("sytui-benchmark:0.1");
  return Object.freeze({
    environmentId: options.environmentId ?? "local-undedicated",
    os: options.os ?? `${process.platform} ${process.release.name}`,
    architecture: options.architecture ?? process.arch,
    cpu: options.cpu ?? cpu,
    memoryBytes: options.memoryBytes ?? totalmem(),
    runtime: options.runtime ?? `Node ${nodeVersion}`,
    compiler: options.compiler ?? "TypeScript native-free reference",
    powerPolicy: options.powerPolicy ?? "undetermined",
    routeHash: options.routeHash ?? sha256Text("headless-memory-route"),
    artifactHash,
    clock: options.clock ?? "performance.now monotonic; no wall-time gate",
  });
}

export function validateBenchmarkRecord(record: BenchmarkResult): ContractResult<BenchmarkResult> {
  const validated = validateContractValue("BenchmarkResult", record);
  if (!validated.ok) return validated;
  return Object.freeze({ ok: true as const, value: record });
}

export function runTierABenchmarks(options: BenchmarkRunOptions = {}): TierABenchmarkReport {
  const workloads = options.workloads ?? TIER_A_WORKLOADS;
  if (workloads.length === 0 || workloads.length > TIER_A_WORKLOADS.length) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `workloads must contain one through ${TIER_A_WORKLOADS.length} entries`,
    );
  }
  for (let index = 0; index < workloads.length; index += 1) {
    if (workloads.indexOf(workloads[index]) !== index) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "workloads must not contain duplicate IDs",
      );
    }
  }
  const samples = boundedCount(options.samples ?? 3, "samples", 1, 100);
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 10);
  const nowMicros = options.nowMicros ?? wallClockMicros;
  const sampleResources = options.sampleResources ?? true;
  const environment = createBenchmarkEnvironment(options.environment);
  const validEnvironment = validateContractValue("BenchmarkEnvironment", environment);
  if (!validEnvironment.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `benchmark environment is invalid: ${validEnvironment.error.code}`,
    );
  }
  const measurements: BenchmarkMeasurement[] = [];

  for (const workloadId of workloads) {
    if (!TIER_A_WORKLOADS.includes(workloadId)) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        `unsupported Tier A workload ${workloadId}`,
      );
    }
    if (workloadId === "W09" && options.adapterProbe === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        "W09 requires the native JSX adapter probe",
      );
    }
    measurements.push(
      measureWorkload(
        workloadId,
        samples,
        warmup,
        options.adapterProbe,
        environment.environmentId,
        nowMicros,
        sampleResources,
      ),
    );
  }

  const correctnessPayload: JsonValue = measurements.map((measurement) => ({
    result: measurement.result.correctnessHash,
    workloadId: measurement.workloadId,
    variant: measurement.variant,
  }));
  const correctnessHash = sha256Text(serializeCanonicalJson(correctnessPayload));
  const artifactHash = sha256Text(
    serializeCanonicalJson({
      benchmarkRevision: BENCHMARK_REVISION,
      environment: { ...environment },
      workloads: workloads as readonly string[],
    }),
  );
  return Object.freeze({
    benchmarkRevision: BENCHMARK_REVISION,
    tier: "A",
    environment,
    dedicatedHost: false,
    wallTimeBudgetsEnforced: false,
    artifactHash,
    correctnessHash,
    measurements: Object.freeze(measurements),
  });
}

function measureWorkload(
  workloadId: TierAWorkload,
  samples: number,
  warmup: number,
  adapterProbe: BenchmarkAdapterProbe | undefined,
  environmentId: string,
  nowMicros: () => number,
  sampleResources: boolean,
): BenchmarkMeasurement {
  for (let index = 0; index < warmup; index += 1) {
    executeWorkload(workloadId, adapterProbe, nowMicros);
  }

  const timings: number[] = [];
  const phaseTotals = emptyPhases();
  const counterTotals = emptyCounters();
  let correctnessHash: string | null = null;
  let variant = "default";
  let peakRss = 0;
  let cpuMicros = 0;

  for (let index = 0; index < samples; index += 1) {
    const beforeCpu = sampleResources ? process.cpuUsage() : undefined;
    const beforeRss = sampleResources ? process.memoryUsage().rss : 0;
    const started = nowMicros();
    let execution: WorkloadExecution;
    try {
      execution = executeWorkload(workloadId, adapterProbe, nowMicros);
    } catch (cause: unknown) {
      if (cause instanceof BenchmarkFailure) throw cause;
      const detail = cause instanceof Error ? cause.message : "unknown failure";
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `${workloadId} failed: ${detail}`,
      );
    }
    const elapsed = Math.max(0, Math.round(nowMicros() - started));
    const afterCpu =
      sampleResources && beforeCpu !== undefined ? process.cpuUsage(beforeCpu) : null;
    const afterRss = sampleResources ? process.memoryUsage().rss : 0;
    timings.push(elapsed);
    peakRss = Math.max(peakRss, beforeRss, afterRss);
    if (afterCpu !== null) cpuMicros += afterCpu.user + afterCpu.system;
    variant = execution.variant;
    for (const phaseName of PHASES) phaseTotals[phaseName] += execution.phases[phaseName];
    addCounters(counterTotals, execution.counters);

    const currentHash = hashJson(execution.correctness);
    if (correctnessHash === null) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
        `${workloadId} produced different correctness hashes across samples`,
      );
    }
  }

  const result: BenchmarkResult = {
    allocations: Math.max(0, Math.round(counterTotals.allocations / samples)),
    artifactHash: sha256Text(`${BENCHMARK_REVISION}:${workloadId}:${variant}`),
    benchmarkRevision: BENCHMARK_REVISION,
    bytes: Math.max(0, Math.round(counterTotals.bytes / samples)),
    changedCells: Math.max(0, Math.round(counterTotals.changedCells / samples)),
    correctnessHash: correctnessHash ?? ZERO_HASH,
    cpuMicros: Math.max(0, cpuMicros),
    environmentId,
    maxMicros: percentile(timings, 1),
    p50Micros: percentile(timings, 0.5),
    p95Micros: percentile(timings, 0.95),
    p99Micros: percentile(timings, 0.99),
    queuePeak: Math.max(0, Math.round(counterTotals.queuePeak / samples)),
    rssBytes: peakRss,
    samples,
    status: "available",
    workloadId,
    writeCalls: Math.max(0, Math.round(counterTotals.writeCalls / samples)),
  };
  const valid = validateBenchmarkRecord(result);
  if (!valid.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${workloadId} produced an invalid BenchmarkResult: ${valid.error.code}`,
    );
  }
  return Object.freeze({
    counters: averageCounters(counterTotals, samples),
    phases: averagePhases(phaseTotals, samples),
    result,
    samplesMicros: Object.freeze([...timings]),
    variant,
    workloadId,
  });
}
