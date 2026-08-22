import { performance } from "node:perf_hooks";

import { sha256Text, type JsonValue } from "@sytui/spec";

import {
  BenchmarkFailure,
  runTierABenchmarks,
  type BenchmarkAdapterProbe,
  type BenchmarkCounters,
  type TierAWorkload,
} from "./benchmarks.ts";
import {
  aggregateCaseCorrectnessHash,
  aggregateCorrectnessHash,
  aggregateCaseCounters,
  aggregateCasePhases,
  addCounterTotals,
  addPhaseTotals,
  averageCounters,
  averagePhases,
  disableTiming,
  emptyCounters,
  emptyPhases,
  fromTierAMeasurement,
  hashJson,
  monotonicSamples,
  mutableCounters,
  mutablePhases,
  percentile,
  toResourceCounters,
  withCaseEvidence,
} from "./dedicated-benchmarks-aggregation.ts";
import {
  boundedCount,
  validateDedicatedEnvironmentManifest,
  validateImplementationBinding,
  validateWorkloads,
} from "./dedicated-benchmarks-manifest.ts";
import {
  DEDICATED_BENCHMARK_REVISION,
  DEDICATED_PHASES,
  DedicatedBenchmarkFailure,
  MIN_TIMING_SAMPLES,
  P4_CASES,
  P4_VARIANTS,
  P4_WORKLOADS,
  type DedicatedBenchmarkCase,
  type DedicatedBenchmarkMeasurement,
  type DedicatedBenchmarkOptions,
  type DedicatedBenchmarkReport,
  type DedicatedBenchmarkResult,
  type DedicatedCaseExecution,
  type DedicatedCaseResult,
  type DedicatedCaseRunner,
  type DedicatedEnvironment,
  type DedicatedPhase,
  type P4Workload,
} from "./dedicated-benchmarks-types.ts";
import { runContentMeasurement } from "./content-benchmark-measurement.ts";

const TIER_A_WORKLOADS = new Set<string>(["W00", "W01", "W02", "W03", "W04", "W07", "W08", "W09"]);
const DEDICATED_COUNTER_KEYS = Object.freeze([
  "allocations",
  "bytes",
  "cellsScanned",
  "changedCells",
  "nodesVisited",
  "queuePeak",
  "writeCalls",
] as const);

interface SyntheticWorkload {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
}

const SYNTHETIC_WORKLOADS: Readonly<Record<"W05" | "W10" | "W11", SyntheticWorkload>> =
  Object.freeze({
    W05: syntheticWorkload(
      "resize-storm-20-to-240-columns-200-events-per-second",
      {
        columns: [20, 40, 80, 120, 160, 200, 240],
        events: 200,
        converged: true,
      },
      { layout: 200, composition: 200, interaction: 200 },
      {
        allocations: 200,
        bytes: 2_400,
        cellsScanned: 48_000,
        changedCells: 20_000,
        nodesVisited: 200,
        queuePeak: 2,
        writeCalls: 200,
      },
      [1_200, 1_300, 1_400],
    ),
    W10: syntheticWorkload(
      "short-write-failure-offsets-resize-reconnect",
      {
        offsets: [0, 1, 2, 3, 4],
        resizeDuringWrite: true,
        reconnect: "baseline-invalidated",
        restoration: "full-rebuild-required",
      },
      { composition: 250, interaction: 150, admission: 100 },
      {
        allocations: 64,
        bytes: 1_024,
        cellsScanned: 2_048,
        changedCells: 128,
        nodesVisited: 32,
        queuePeak: 2,
        writeCalls: 10,
      },
      [1_600, 1_700, 1_800],
    ),
    W11: syntheticWorkload(
      "idle-and-endurance-no-animation-bounded-logs",
      { animation: false, durationEvents: 10_000, invalidationFreeFrames: 0, logEntries: 128 },
      { admission: 100, interaction: 100 },
      {
        allocations: 128,
        bytes: 3_072,
        cellsScanned: 4_096,
        changedCells: 0,
        nodesVisited: 1,
        queuePeak: 1,
        writeCalls: 1,
      },
      [500, 500, 500],
    ),
  });
export function runDedicatedBenchmarks(
  options: DedicatedBenchmarkOptions,
): DedicatedBenchmarkReport {
  validateDedicatedEnvironmentManifest(options.manifest);
  const environment = options.manifest.environments.find(
    (candidate) => candidate.environmentId === options.environmentId,
  );
  if (environment === undefined) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      `environment ${options.environmentId} is not present in the manifest`,
    );
  }
  const workloads = options.workloads ?? P4_WORKLOADS;
  validateWorkloads(workloads);
  const timingGate = environment.timingGate;
  const samples = boundedCount(
    options.samples ?? (timingGate ? MIN_TIMING_SAMPLES : 3),
    "samples",
    timingGate ? MIN_TIMING_SAMPLES : 1,
    100,
  );
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 10);
  const clock = timingGate ? undefined : createDeterministicClock();
  if (timingGate) validateTimingRun(options, environment);
  const context: DedicatedRunContext = {
    adapterProbe: options.adapterProbe,
    caseRunner: options.caseRunner,
    clock,
    environment,
    samples,
    timingGate,
    warmup,
  };
  const records = workloads.map((workloadId) => runDedicatedWorkload(workloadId, context));
  validateExpectedCorrectness(records, options.expectedCorrectness);
  const resourceCounters = records.map(toResourceCounters);
  const limitations = [...environment.limitations];
  if (!timingGate && environment.nextCommand !== null) limitations.push(environment.nextCommand);
  const hasUnavailableRecord = records.some((record) => record.result.status === "unavailable");
  return Object.freeze({
    schemaVersion: 1,
    ticket: "P4-04",
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    status: reportStatus(timingGate, hasUnavailableRecord, environment.availability),
    environmentId: environment.environmentId,
    manifestHash: options.manifest.manifestHash,
    dedicatedHost: environment.dedicatedHost,
    timingGate,
    tracesEnabled: false,
    correctnessHash: aggregateCorrectnessHash(records),
    records: Object.freeze(records),
    resourceCounters: Object.freeze(resourceCounters),
    limitations: Object.freeze(limitations),
    rollback: Object.freeze({ status: "not-needed" as const, baselineHash: null }),
  });
}

interface DedicatedRunContext {
  readonly adapterProbe: BenchmarkAdapterProbe | undefined;
  readonly caseRunner: DedicatedCaseRunner | undefined;
  readonly clock: (() => number) | undefined;
  readonly environment: DedicatedEnvironment;
  readonly samples: number;
  readonly timingGate: boolean;
  readonly warmup: number;
}

function validateTimingRun(
  options: DedicatedBenchmarkOptions,
  environment: DedicatedEnvironment,
): void {
  validateImplementationBinding(options.implementation, environment);
  if (options.caseRunner === undefined) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "timing-gated runs require an independent case runner for every canonical case",
    );
  }
}

function runDedicatedWorkload(
  workloadId: P4Workload,
  context: DedicatedRunContext,
): DedicatedBenchmarkMeasurement {
  const { environment } = context;
  if (workloadId === "W06") {
    if (!context.timingGate) {
      const limitation =
        environment.availability === "unavailable"
          ? (environment.nextCommand ?? "dedicated host is unavailable")
          : "timing gate disabled because this environment is not dedicated";
      return runContentMeasurement(environment, context.clock, limitation);
    }
    return runCaseBackedWorkload(
      workloadId,
      environment,
      context.samples,
      context.warmup,
      context.caseRunner,
    );
  }
  if (environment.availability === "unavailable") {
    const limitation = environment.nextCommand ?? "dedicated host is unavailable";
    return isTierAWorkload(workloadId)
      ? unavailableMeasurement(workloadId, environment.environmentId, limitation)
      : unavailableSyntheticMeasurement(workloadId, environment.environmentId, limitation);
  }
  if (context.timingGate) {
    return runCaseBackedWorkload(
      workloadId,
      environment,
      context.samples,
      context.warmup,
      context.caseRunner,
    );
  }
  if (isTierAWorkload(workloadId)) {
    return runTierAWorkload(
      workloadId,
      environment,
      context.samples,
      context.warmup,
      context.adapterProbe,
      context.clock,
      false,
    );
  }
  return syntheticMeasurement(workloadId, environment);
}

function validateExpectedCorrectness(
  records: readonly DedicatedBenchmarkMeasurement[],
  expected: DedicatedBenchmarkOptions["expectedCorrectness"],
): void {
  if (expected === undefined) return;
  for (const measurement of records) {
    const expectedHash = expected[measurement.workloadId];
    if (expectedHash !== undefined && expectedHash !== measurement.result.correctnessHash) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_CORRECTNESS_MISMATCH",
        `${measurement.workloadId} correctness hash differs from the pinned baseline`,
      );
    }
  }
}

function reportStatus(
  timingGate: boolean,
  hasUnavailableRecord: boolean,
  availability: DedicatedEnvironment["availability"],
): DedicatedBenchmarkReport["status"] {
  if (timingGate && !hasUnavailableRecord) return "available";
  if (timingGate) return "conditional";
  return availability === "unavailable" ? "blocked" : "conditional";
}

export function createDeterministicClock(stepMicros = 100): () => number {
  if (!Number.isInteger(stepMicros) || stepMicros <= 0) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "deterministic clock step must be a positive integer",
    );
  }
  let now = 0;
  return () => {
    now += stepMicros;
    return now;
  };
}

function runTierAWorkload(
  workloadId: TierAWorkload,
  environment: DedicatedEnvironment,
  samples: number,
  warmup: number,
  adapterProbe: BenchmarkAdapterProbe | undefined,
  clock: (() => number) | undefined,
  timingGate: boolean,
): DedicatedBenchmarkMeasurement {
  try {
    const report = runTierABenchmarks({
      adapterProbe,
      environment: environment,
      sampleResources: timingGate,
      samples,
      warmup,
      ...(clock === undefined ? {} : { nowMicros: clock }),
      workloads: [workloadId],
    });
    const source = report.measurements[0];
    if (source === undefined) throw new Error(`${workloadId} did not produce a measurement`);
    return timingGate ? fromTierAMeasurement(source) : disableTiming(source);
  } catch (cause: unknown) {
    if (cause instanceof BenchmarkFailure && cause.code === "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE") {
      return unavailableMeasurement(
        workloadId,
        environment.environmentId,
        "native JSX adapter probe is unavailable; run the adapter harness before enabling W09",
      );
    }
    const detail = cause instanceof Error ? cause.message : "unknown workload failure";
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_WORKLOAD_FAILED",
      `${workloadId} failed: ${detail}`,
    );
  }
}

function runCaseBackedWorkload(
  workloadId: P4Workload,
  environment: DedicatedEnvironment,
  samples: number,
  warmup: number,
  caseRunner: DedicatedCaseRunner | undefined,
): DedicatedBenchmarkMeasurement {
  if (caseRunner === undefined) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "timing-gated runs require an independent case runner for every canonical case",
    );
  }
  const timing = Object.freeze({
    status: "enabled" as const,
    claimed: true,
    source: "dedicated-monotonic-clock" as const,
  });
  const caseResults = P4_CASES[workloadId].map((benchmarkCase) =>
    runDedicatedCase(workloadId, benchmarkCase, samples, warmup, caseRunner, timing),
  );
  const samplesMicros = Object.freeze(
    caseResults.flatMap((caseResult) => caseResult.samplesMicros),
  );
  const counters = aggregateCaseCounters(caseResults);
  const phases = aggregateCasePhases(caseResults);
  const correctnessHash = aggregateCaseCorrectnessHash(caseResults);
  const result: DedicatedBenchmarkResult = Object.freeze({
    allocations: counters.allocations,
    artifactHash: sha256Text(
      `${DEDICATED_BENCHMARK_REVISION}:${workloadId}:${P4_VARIANTS[workloadId]}`,
    ),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: counters.bytes,
    changedCells: counters.changedCells,
    correctnessHash,
    cpuMicros: caseResults.reduce((total, caseResult) => total + caseResult.cpuMicros, 0),
    environmentId: environment.environmentId,
    maxMicros: percentile(samplesMicros, 1),
    p50Micros: percentile(samplesMicros, 0.5),
    p95Micros: percentile(samplesMicros, 0.95),
    p99Micros: percentile(samplesMicros, 0.99),
    queuePeak: counters.queuePeak,
    rssBytes: caseResults.reduce((peak, caseResult) => Math.max(peak, caseResult.rssBytes), 0),
    samples: samplesMicros.length,
    status: "available",
    variant: P4_VARIANTS[workloadId],
    workloadId,
    writeCalls: counters.writeCalls,
  });
  return Object.freeze({
    workloadId,
    variant: P4_VARIANTS[workloadId],
    result,
    phases,
    counters,
    samplesMicros,
    cases: Object.freeze(P4_CASES[workloadId]),
    caseResults: Object.freeze(caseResults),
    timing,
    limitation: null,
  });
}

function runDedicatedCase(
  workloadId: P4Workload,
  benchmarkCase: DedicatedBenchmarkCase,
  samples: number,
  warmup: number,
  caseRunner: DedicatedCaseRunner,
  timing: DedicatedCaseResult["timing"],
): DedicatedCaseResult {
  for (let index = 0; index < warmup; index += 1) {
    runCaseExecution(workloadId, benchmarkCase, caseRunner);
  }
  const samplesMicros: number[] = [];
  const phaseTotals = mutablePhases();
  const counterTotals = mutableCounters();
  let correctnessHash: string | null = null;
  let cpuMicros = 0;
  let rssBytes = 0;
  for (let index = 0; index < samples; index += 1) {
    const beforeCpu = process.cpuUsage();
    const beforeRss = process.memoryUsage().rss;
    const started = monotonicMicros();
    const execution = runCaseExecution(workloadId, benchmarkCase, caseRunner);
    const elapsed = Math.max(0, Math.round(monotonicMicros() - started));
    const afterCpu = process.cpuUsage(beforeCpu);
    samplesMicros.push(elapsed);
    cpuMicros += afterCpu.user + afterCpu.system;
    rssBytes = Math.max(rssBytes, beforeRss, process.memoryUsage().rss);
    addPhaseTotals(phaseTotals, execution.phases);
    addCounterTotals(counterTotals, execution.counters);
    const currentHash = hashJson(execution.correctness);
    if (correctnessHash === null) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_CORRECTNESS_MISMATCH",
        `${workloadId}/${benchmarkCase.caseId} produced different correctness hashes across samples`,
      );
    }
  }
  const averagedPhases = averagePhases(phaseTotals, samples);
  const averagedCounters = averageCounters(counterTotals, samples);
  const caseCorrectnessHash =
    correctnessHash ??
    hashJson({
      workloadId,
      caseId: benchmarkCase.caseId,
      cardinality: benchmarkCase.cardinality,
    });
  return Object.freeze({
    caseId: benchmarkCase.caseId,
    cardinality: benchmarkCase.cardinality,
    status: "available" as const,
    correctnessHash: hashJson({
      caseId: benchmarkCase.caseId,
      cardinality: benchmarkCase.cardinality,
      correctnessHash: caseCorrectnessHash,
      workloadId,
    }),
    samplesMicros: monotonicSamples(samplesMicros),
    p50Micros: percentile(samplesMicros, 0.5),
    p95Micros: percentile(samplesMicros, 0.95),
    p99Micros: percentile(samplesMicros, 0.99),
    maxMicros: percentile(samplesMicros, 1),
    phases: averagedPhases,
    counters: averagedCounters,
    cpuMicros,
    rssBytes,
    eventLoopUtilizationMicros: 0,
    coalescedWork: 0,
    timing,
  });
}

function runCaseExecution(
  workloadId: P4Workload,
  benchmarkCase: DedicatedBenchmarkCase,
  caseRunner: DedicatedCaseRunner,
): DedicatedCaseExecution {
  try {
    const execution: unknown = caseRunner(workloadId, benchmarkCase);
    if (!isCaseExecution(execution)) {
      throw new Error("case runner returned an invalid execution");
    }
    hashJson(execution.correctness);
    return execution;
  } catch (cause: unknown) {
    if (cause instanceof DedicatedBenchmarkFailure) throw cause;
    const detail = cause instanceof Error ? cause.message : "unknown case failure";
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_WORKLOAD_FAILED",
      `${workloadId}/${benchmarkCase.caseId} failed: ${detail}`,
    );
  }
}

function isCaseExecution(value: unknown): value is DedicatedCaseExecution {
  const record = objectRecord(value);
  const phases = objectRecord(record?.phases);
  const counters = objectRecord(record?.counters);
  return (
    record !== null &&
    phases !== null &&
    hasExactKeys(phases, DEDICATED_PHASES) &&
    DEDICATED_PHASES.every((phase) => nonNegativeNumber(phases[phase])) &&
    counters !== null &&
    hasExactKeys(counters, DEDICATED_COUNTER_KEYS) &&
    Object.values(counters).every(
      (counter) => typeof counter === "number" && nonNegativeCounter(counter),
    )
  );
}

function objectRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) record[key] = entry;
  return record;
}

function hasExactKeys(value: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function monotonicMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1_000));
}
function nonNegativeCounter(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isTierAWorkload(workloadId: P4Workload): workloadId is TierAWorkload {
  return TIER_A_WORKLOADS.has(workloadId);
}

function syntheticMeasurement(
  workloadId: Exclude<P4Workload, TierAWorkload | "W06">,
  environment: DedicatedEnvironment,
): DedicatedBenchmarkMeasurement {
  const workload = SYNTHETIC_WORKLOADS[workloadId];
  const result: DedicatedBenchmarkResult = {
    allocations: 0,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:${workloadId}:${workload.variant}`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: 0,
    changedCells: 0,
    correctnessHash: hashJson(workload.correctness),
    cpuMicros: 0,
    environmentId: environment.environmentId,
    maxMicros: 0,
    p50Micros: 0,
    p95Micros: 0,
    p99Micros: 0,
    queuePeak: 0,
    rssBytes: 0,
    samples: 0,
    status: "unavailable",
    variant: workload.variant,
    workloadId,
    writeCalls: 0,
  };
  return withCaseEvidence({
    workloadId,
    variant: workload.variant,
    result: Object.freeze(result),
    phases: emptyPhases(),
    counters: emptyCounters(),
    samplesMicros: Object.freeze([]),
    timing: Object.freeze({
      status: "disabled" as const,
      claimed: false,
      source: "disabled" as const,
    }),
    limitation: "host-owned route is unavailable; deterministic scenario is correctness-only",
  });
}

function unavailableSyntheticMeasurement(
  workloadId: Exclude<P4Workload, TierAWorkload | "W06">,
  environmentId: string,
  limitation: string,
): DedicatedBenchmarkMeasurement {
  const workload = SYNTHETIC_WORKLOADS[workloadId];
  const correctnessHash = hashJson({ workloadId, status: "unavailable" });
  const result: DedicatedBenchmarkResult = {
    allocations: 0,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:${workloadId}:unavailable`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: 0,
    changedCells: 0,
    correctnessHash,
    cpuMicros: 0,
    environmentId,
    maxMicros: 0,
    p50Micros: 0,
    p95Micros: 0,
    p99Micros: 0,
    queuePeak: 0,
    rssBytes: 0,
    samples: 0,
    status: "unavailable",
    variant: workload.variant,
    workloadId,
    writeCalls: 0,
  };
  return withCaseEvidence({
    workloadId,
    variant: workload.variant,
    result: Object.freeze(result),
    phases: emptyPhases(),
    counters: emptyCounters(),
    samplesMicros: Object.freeze([]),
    timing: Object.freeze({
      status: "disabled" as const,
      claimed: false,
      source: "disabled" as const,
    }),
    limitation,
  });
}

function unavailableMeasurement(
  workloadId: TierAWorkload,
  environmentId: string,
  limitation: string,
): DedicatedBenchmarkMeasurement {
  const variant = P4_VARIANTS[workloadId];
  const correctnessHash = hashJson({ workloadId, status: "unavailable" });
  const result: DedicatedBenchmarkResult = {
    allocations: 0,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:${workloadId}:${variant}`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: 0,
    changedCells: 0,
    correctnessHash,
    cpuMicros: 0,
    environmentId,
    maxMicros: 0,
    p50Micros: 0,
    p95Micros: 0,
    p99Micros: 0,
    queuePeak: 0,
    rssBytes: 0,
    samples: 0,
    status: "unavailable",
    variant,
    workloadId,
    writeCalls: 0,
  };
  return withCaseEvidence({
    workloadId,
    variant,
    result: Object.freeze(result),
    phases: emptyPhases(),
    counters: emptyCounters(),
    samplesMicros: Object.freeze([]),
    timing: Object.freeze({
      status: "disabled" as const,
      claimed: false,
      source: "disabled" as const,
    }),
    limitation,
  });
}

function syntheticWorkload(
  variant: string,
  correctness: JsonValue,
  phaseValues: Readonly<Partial<Record<DedicatedPhase, number>>>,
  counters: BenchmarkCounters,
  samplesMicros: readonly number[],
): SyntheticWorkload {
  return Object.freeze({
    variant,
    correctness,
    phases: Object.freeze({ ...emptyPhases(), ...phaseValues }),
    counters: Object.freeze(counters),
    samplesMicros: Object.freeze([...samplesMicros]),
  });
}
