import { performance } from "node:perf_hooks";

import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

import { runSoakWorkload } from "./soak-benchmarks-workloads.ts";
import {
  SOAK_BENCHMARK_REVISION,
  SOAK_BENCHMARK_SCHEMA_VERSION,
  SOAK_WORKLOADS,
  SoakBenchmarkFailure,
  type SoakExecution,
  type SoakMeasurement,
  type SoakMetrics,
  type SoakOptions,
  type SoakProvenance,
  type SoakReceipt,
  type SoakReport,
  type SoakThreshold,
  type SoakWorkload,
  type SoakResourceSample,
} from "./soak-benchmarks-types.ts";

export {
  SOAK_BENCHMARK_REVISION,
  SOAK_BENCHMARK_SCHEMA_VERSION,
  SOAK_WORKLOADS,
} from "./soak-benchmarks-types.ts";
export { SOAK_WORKLOAD_CARDINALITY } from "./soak-benchmarks-workloads.ts";
export type {
  SoakClockSource,
  SoakExecution,
  SoakMeasurement,
  SoakMeasurementOutcome,
  SoakMetrics,
  SoakOptions,
  SoakProvenance,
  SoakReceipt,
  SoakReport,
  SoakReportStatus,
  SoakResourceSample,
  SoakResourceSource,
  SoakThreshold,
  SoakWorkload,
} from "./soak-benchmarks-types.ts";
export { SoakBenchmarkFailure } from "./soak-benchmarks-types.ts";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_SAMPLES = 100;
const MAX_WARMUP = 10;

/** Conservative diagnostics; enforcement still requires a trusted host receipt. */
export const SOAK_THRESHOLDS: Readonly<Record<SoakWorkload, SoakThreshold>> = Object.freeze({
  "stream-32k": makeThreshold(
    2_000_000,
    4_000_000,
    256 * 1024 * 1024,
    192 * 1024 * 1024,
    32_768,
    1,
  ),
  "virtual-scroll-1m": makeThreshold(
    2_000_000,
    4_000_000,
    128 * 1024 * 1024,
    96 * 1024 * 1024,
    64,
    1,
  ),
  "pointer-flood": makeThreshold(
    2_000_000,
    4_000_000,
    128 * 1024 * 1024,
    96 * 1024 * 1024,
    1_024,
    1,
  ),
  "resize-storm": makeThreshold(2_000_000, 4_000_000, 128 * 1024 * 1024, 96 * 1024 * 1024, 64, 1),
  "repeat-render": makeThreshold(
    4_000_000,
    8_000_000,
    192 * 1024 * 1024,
    128 * 1024 * 1024,
    128,
    1,
  ),
  "large-document": makeThreshold(2_000_000, 4_000_000, 128 * 1024 * 1024, 96 * 1024 * 1024, 8, 1),
});

export function runSoakBenchmarks(options: SoakOptions): SoakReport {
  const workloads = normalizeWorkloads(options.workloads);
  const samples = boundedCount(options.samples ?? 1, "samples", 1, MAX_SAMPLES);
  const warmup = boundedCount(options.warmup ?? 0, "warmup", 0, MAX_WARMUP);
  const thresholds = normalizeThresholds(options.thresholds);
  validateProvenance(options.provenance);
  const clock = monotonicClock(options.nowMicros ?? defaultNowMicros);
  const resourceSampler = options.sampleResources ?? processResourceSample;
  const measurements = workloads.map((workload) =>
    measureWorkload(workload, {
      clock,
      resourceSampler,
      samples,
      thresholds: thresholds[workload] ?? SOAK_THRESHOLDS[workload],
      warmup,
    }),
  );
  const correctnessHash = hashJson(
    measurements.map((measurement) => ({
      correctnessHash: measurement.correctnessHash,
      workloadId: measurement.workloadId,
    })),
  );
  const enforceable = isTrustedProvenance(options.provenance, options.enforceThresholds === true);
  const hasFailure = measurements.some(
    (measurement) =>
      measurement.thresholdOutcome === "over-threshold" ||
      measurement.thresholdOutcome === "not-measured",
  );
  const limitations = [...options.provenance.limitations];
  if (!enforceable) {
    limitations.push(
      options.enforceThresholds === true
        ? "trusted timing admission is unavailable for this provenance"
        : "latency and memory thresholds are diagnostic only on this host",
    );
  }
  if (!options.provenance.resources.gcObserved) {
    limitations.push("garbage-collection pause samples were not observed");
  }
  return Object.freeze({
    benchmarkRevision: SOAK_BENCHMARK_REVISION,
    correctnessHash,
    limitations: Object.freeze(uniqueStrings(limitations)),
    measurements: Object.freeze(measurements),
    provenance: options.provenance,
    schemaVersion: SOAK_BENCHMARK_SCHEMA_VERSION,
    status: hasFailure
      ? enforceable
        ? "failed"
        : "diagnostic"
      : enforceable
        ? "passed"
        : options.enforceThresholds === true
          ? "blocked"
          : "diagnostic",
    thresholdsEnforced: enforceable,
    ticket: "R1-06",
  });
}

export function createSoakReceipt(report: SoakReport): SoakReceipt {
  if (report.status !== "passed" || !report.thresholdsEnforced) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "a passing trusted soak report is required before creating a receipt",
    );
  }
  validateProvenance(report.provenance);
  if (!isTrustedProvenance(report.provenance, true)) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "soak receipt provenance is not trusted",
    );
  }
  const unsigned = {
    benchmarkRevision: report.benchmarkRevision,
    correctnessHash: report.correctnessHash,
    measurements: report.measurements,
    provenance: report.provenance,
    schemaVersion: report.schemaVersion,
    status: "passed" as const,
    ticket: report.ticket,
  };
  return Object.freeze({
    ...unsigned,
    receiptHash: hashReceipt(unsigned),
  });
}

export function assertSoakGate(report: SoakReport): void {
  if (report.status !== "passed" || !report.thresholdsEnforced) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      report.limitations[0] ?? "trusted soak thresholds did not pass",
    );
  }
}

export function createDeterministicSoakClock(stepMicros = 100): () => number {
  if (!Number.isSafeInteger(stepMicros) || stepMicros <= 0) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "deterministic soak clock step must be a positive integer",
    );
  }
  let now = 0;
  return () => {
    now += stepMicros;
    return now;
  };
}

export function createDeterministicSoakResourceSampler(
  sample: SoakResourceSample = { heapUsedBytes: 1, rssBytes: 1 },
): () => SoakResourceSample {
  validateResourceSample(sample);
  return () => sample;
}

function measureWorkload(
  workload: SoakWorkload,
  context: {
    readonly clock: () => number;
    readonly resourceSampler: () => SoakResourceSample;
    readonly samples: number;
    readonly thresholds: SoakThreshold;
    readonly warmup: number;
  },
): SoakMeasurement {
  for (let index = 0; index < context.warmup; index += 1) runWorkload(workload);
  const durations: number[] = [];
  let correctnessHash: string | undefined;
  let execution: SoakExecution | undefined;
  let metrics: SoakMetrics | undefined;
  for (let index = 0; index < context.samples; index += 1) {
    const started = context.clock();
    const before = readResources(context.resourceSampler);
    const current = runWorkload(workload);
    const after = readResources(context.resourceSampler);
    const elapsed = context.clock() - started;
    if (!Number.isSafeInteger(elapsed) || elapsed < 0) {
      throw new SoakBenchmarkFailure(
        "SYTUI_SOAK_CLOCK_FAILED",
        `${workload} returned a negative or non-integer duration`,
      );
    }
    durations.push(elapsed);
    const currentHash = hashJson(current.correctness);
    if (correctnessHash === undefined) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new SoakBenchmarkFailure(
        "SYTUI_SOAK_CORRECTNESS_MISMATCH",
        `${workload} changed correctness across samples`,
      );
    }
    execution = current;
    metrics = mergeMetrics(metrics, current.metrics, before, after);
  }
  if (execution === undefined || metrics === undefined || correctnessHash === undefined) {
    throw new SoakBenchmarkFailure("SYTUI_SOAK_WORKLOAD_FAILED", `${workload} produced no sample`);
  }
  const outcome = thresholdOutcome(metrics, durations, context.thresholds);
  return Object.freeze({
    correctnessHash,
    maxMicros: percentile(durations, 1),
    metrics,
    p50Micros: percentile(durations, 0.5),
    p95Micros: percentile(durations, 0.95),
    samplesMicros: Object.freeze(durations),
    threshold: context.thresholds,
    thresholdOutcome: outcome,
    variant: execution.variant,
    workloadId: workload,
  });
}

function runWorkload(workload: SoakWorkload): SoakExecution {
  try {
    return runSoakWorkload(workload);
  } catch (cause: unknown) {
    if (cause instanceof SoakBenchmarkFailure) throw cause;
    const detail = cause instanceof Error ? cause.message : "unknown workload failure";
    throw new SoakBenchmarkFailure("SYTUI_SOAK_WORKLOAD_FAILED", `${workload} failed: ${detail}`);
  }
}

function thresholdOutcome(
  metrics: SoakMetrics,
  durations: readonly number[],
  threshold: SoakThreshold,
): "within-threshold" | "over-threshold" | "not-measured" {
  if (
    percentile(durations, 0.95) > threshold.p95Micros ||
    percentile(durations, 1) > threshold.maxMicros ||
    metrics.rssBytes > threshold.rssBytes ||
    metrics.heapUsedBytes > threshold.heapUsedBytes ||
    metrics.retainedItems > threshold.retainedItems ||
    metrics.queuePeak > threshold.queuePeak
  ) {
    return "over-threshold";
  }
  if (threshold.gcPauseMicros !== undefined && metrics.gcPauseMicros === undefined) {
    return "not-measured";
  }
  if (
    threshold.gcPauseMicros !== undefined &&
    metrics.gcPauseMicros !== undefined &&
    metrics.gcPauseMicros > threshold.gcPauseMicros
  ) {
    return "over-threshold";
  }
  return "within-threshold";
}

function mergeMetrics(
  previous: SoakMetrics | undefined,
  execution: SoakMetrics,
  before: SoakResourceSample,
  after: SoakResourceSample,
): SoakMetrics {
  const gcPauseMicros = Math.max(
    execution.gcPauseMicros ?? 0,
    before.gcPauseMicros ?? 0,
    after.gcPauseMicros ?? 0,
    previous?.gcPauseMicros ?? 0,
  );
  const gcObserved =
    execution.gcPauseMicros !== undefined ||
    before.gcPauseMicros !== undefined ||
    after.gcPauseMicros !== undefined ||
    previous?.gcPauseMicros !== undefined;
  return Object.freeze({
    bytes: Math.max(previous?.bytes ?? 0, execution.bytes),
    events: Math.max(previous?.events ?? 0, execution.events),
    frames: Math.max(previous?.frames ?? 0, execution.frames),
    heapUsedBytes: Math.max(
      previous?.heapUsedBytes ?? 0,
      execution.heapUsedBytes,
      before.heapUsedBytes,
      after.heapUsedBytes,
    ),
    operations: Math.max(previous?.operations ?? 0, execution.operations),
    queuePeak: Math.max(previous?.queuePeak ?? 0, execution.queuePeak),
    retainedItems: Math.max(previous?.retainedItems ?? 0, execution.retainedItems),
    rssBytes: Math.max(
      previous?.rssBytes ?? 0,
      execution.rssBytes,
      before.rssBytes,
      after.rssBytes,
    ),
    sourceCalls: Math.max(previous?.sourceCalls ?? 0, execution.sourceCalls),
    ...(gcObserved ? { gcPauseMicros } : {}),
  });
}

function validateProvenance(provenance: SoakProvenance): void {
  if (!validProvenanceIdentity(provenance)) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "soak provenance requires unique relative source paths and pinned SHA-256 identities",
    );
  }
  if (!validProvenanceClock(provenance)) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "soak provenance requires a positive monotonic clock resolution",
    );
  }
  if (!validProvenanceResources(provenance)) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "soak provenance requires an explicit bounded resource sampler",
    );
  }
  if (provenance.timingClaimed && provenance.clock.source !== "dedicated-monotonic-clock") {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      "timing claims require the dedicated monotonic clock source",
    );
  }
}

function validProvenanceIdentity(provenance: SoakProvenance): boolean {
  if (provenance === null || typeof provenance !== "object") return false;
  if (
    typeof provenance.environmentId !== "string" ||
    provenance.environmentId.length === 0 ||
    typeof provenance.artifactHash !== "string" ||
    !SHA256_PATTERN.test(provenance.artifactHash) ||
    provenance.route === null ||
    typeof provenance.route !== "object" ||
    typeof provenance.route.routeHash !== "string" ||
    !SHA256_PATTERN.test(provenance.route.routeHash) ||
    typeof provenance.route.routeId !== "string" ||
    provenance.route.routeId.length === 0 ||
    typeof provenance.runtime !== "string" ||
    provenance.runtime.length === 0 ||
    !Array.isArray(provenance.sourcePaths) ||
    provenance.sourcePaths.length === 0
  ) {
    return false;
  }
  return (
    provenance.sourcePaths.every(
      (path) =>
        typeof path === "string" &&
        path.length > 0 &&
        !path.startsWith("/") &&
        !path.split("/").includes(".."),
    ) && new Set<string>(provenance.sourcePaths).size === provenance.sourcePaths.length
  );
}

function validProvenanceClock(provenance: SoakProvenance): boolean {
  const clock = provenance.clock;
  return (
    clock !== null &&
    typeof clock === "object" &&
    clock.wallClock === "excluded" &&
    Number.isSafeInteger(clock.resolutionMicros) &&
    clock.resolutionMicros > 0
  );
}

function validProvenanceResources(provenance: SoakProvenance): boolean {
  const resources = provenance.resources;
  return (
    resources !== null &&
    typeof resources === "object" &&
    (resources.source === "process-memory-usage" ||
      resources.source === "injected-resource-sampler") &&
    typeof resources.gcObserved === "boolean" &&
    typeof provenance.dedicatedHost === "boolean" &&
    typeof provenance.timingClaimed === "boolean" &&
    Array.isArray(provenance.limitations) &&
    provenance.limitations.every((limitation) => typeof limitation === "string")
  );
}

function isTrustedProvenance(provenance: SoakProvenance, enforce: boolean): boolean {
  return (
    enforce &&
    provenance.timingClaimed &&
    provenance.dedicatedHost &&
    provenance.clock.source === "dedicated-monotonic-clock" &&
    provenance.resources.source === "process-memory-usage" &&
    provenance.limitations.length === 0
  );
}

function normalizeWorkloads(value: readonly SoakWorkload[] | undefined): readonly SoakWorkload[] {
  const workloads = value ?? SOAK_WORKLOADS;
  if (workloads.length === 0 || workloads.length > SOAK_WORKLOADS.length) {
    throw new SoakBenchmarkFailure("SYTUI_SOAK_INVALID_RUN", "soak workloads are out of bounds");
  }
  const seen = new Set<SoakWorkload>();
  for (const workload of workloads) {
    if (!SOAK_WORKLOADS.includes(workload) || seen.has(workload)) {
      throw new SoakBenchmarkFailure(
        "SYTUI_SOAK_INVALID_RUN",
        `unsupported or duplicate soak workload ${workload}`,
      );
    }
    seen.add(workload);
  }
  return Object.freeze([...workloads]);
}

function normalizeThresholds(
  overrides: Partial<Record<SoakWorkload, SoakThreshold>> | undefined,
): Partial<Record<SoakWorkload, SoakThreshold>> {
  if (overrides === undefined) return {};
  for (const [workload, value] of Object.entries(overrides)) {
    if (!isSoakWorkload(workload) || value === undefined) {
      throw new SoakBenchmarkFailure(
        "SYTUI_SOAK_INVALID_RUN",
        `unsupported soak threshold ${workload}`,
      );
    }
    validateThreshold(value);
  }
  return Object.freeze({ ...overrides });
}

function validateThreshold(value: SoakThreshold): void {
  const fields: readonly (keyof SoakThreshold)[] = [
    "p95Micros",
    "maxMicros",
    "rssBytes",
    "heapUsedBytes",
    "retainedItems",
    "queuePeak",
  ];
  for (const field of fields) {
    const number = value[field];
    if (number === undefined || !Number.isSafeInteger(number) || number < 0) {
      throw new SoakBenchmarkFailure("SYTUI_SOAK_INVALID_RUN", `invalid soak threshold ${field}`);
    }
  }
  if (
    value.gcPauseMicros !== undefined &&
    (!Number.isSafeInteger(value.gcPauseMicros) || value.gcPauseMicros < 0)
  ) {
    throw new SoakBenchmarkFailure("SYTUI_SOAK_INVALID_RUN", "invalid soak GC threshold");
  }
}

function boundedCount(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_INVALID_RUN",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function monotonicClock(read: () => number): () => number {
  let previous: number | undefined;
  return () => {
    let value: number;
    try {
      value = read();
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : "unknown clock failure";
      throw new SoakBenchmarkFailure("SYTUI_SOAK_CLOCK_FAILED", detail);
    }
    if (!Number.isSafeInteger(value) || value < 0 || (previous !== undefined && value < previous)) {
      throw new SoakBenchmarkFailure(
        "SYTUI_SOAK_CLOCK_FAILED",
        "soak clock must return non-negative monotonic safe integers",
      );
    }
    previous = value;
    return value;
  };
}

function readResources(read: () => SoakResourceSample): SoakResourceSample {
  try {
    const value = read();
    validateResourceSample(value);
    return value;
  } catch (cause: unknown) {
    if (cause instanceof SoakBenchmarkFailure) throw cause;
    const detail = cause instanceof Error ? cause.message : "unknown resource failure";
    throw new SoakBenchmarkFailure("SYTUI_SOAK_RESOURCE_FAILED", detail);
  }
}

function validateResourceSample(value: SoakResourceSample): void {
  if (
    value === null ||
    typeof value !== "object" ||
    !Number.isSafeInteger(value.rssBytes) ||
    value.rssBytes < 0 ||
    !Number.isSafeInteger(value.heapUsedBytes) ||
    value.heapUsedBytes < 0 ||
    (value.gcPauseMicros !== undefined &&
      (!Number.isSafeInteger(value.gcPauseMicros) || value.gcPauseMicros < 0))
  ) {
    throw new SoakBenchmarkFailure(
      "SYTUI_SOAK_RESOURCE_FAILED",
      "soak resource sampler returned an invalid bounded sample",
    );
  }
}

function processResourceSample(): SoakResourceSample {
  const memory = process.memoryUsage();
  return { heapUsedBytes: memory.heapUsed, rssBytes: memory.rss };
}

function defaultNowMicros(): number {
  return Math.round(performance.now() * 1_000);
}

function makeThreshold(
  p95Micros: number,
  maxMicros: number,
  rssBytes: number,
  heapUsedBytes: number,
  retainedItems: number,
  queuePeak: number,
): SoakThreshold {
  return Object.freeze({
    gcPauseMicros: 0,
    heapUsedBytes,
    maxMicros,
    p95Micros,
    queuePeak,
    retainedItems,
    rssBytes,
  });
}

function percentile(values: readonly number[], ratio: number): number {
  const ordered = values.toSorted((left, right) => left - right);
  if (ordered.length === 0) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function hashReceipt(value: object): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new SoakBenchmarkFailure("SYTUI_SOAK_INVALID_RUN", "soak receipt is not serializable");
  }
  return sha256Text(serialized);
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set<string>(values)];
}

function isSoakWorkload(value: string): value is SoakWorkload {
  return SOAK_WORKLOADS.some((workload) => workload === value);
}
