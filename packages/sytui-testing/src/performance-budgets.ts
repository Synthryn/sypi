import { performance } from "node:perf_hooks";

import { sha256Text, serializeCanonicalJson, type JsonValue } from "@sytui/spec";

import {
  NamedPerformanceFailure,
  MAX_NAMED_PERFORMANCE_METRIC,
  namedPerformanceGateBlockReason,
  hasMeasuredNamedPerformanceMetric,
  metricsJson,
  observeNamedPerformanceMetricSample,
  observedMetricsForSamples,
  readNamedPerformanceResourceSample,
  resolveNamedPerformanceRequiredMetrics,
  normalizeNamedPerformanceThresholds,
  resolveNamedPerformanceEvidence,
  sampleNamedPerformanceResources,
  summarizeNamedPerformanceGate,
  type NamedPerformanceMetricObservation,
  type NamedPerformanceResourceSampler,
  validateNamedPerformanceMetrics,
  stableMetricsJson,
} from "./performance-budgets-gate.ts";
import {
  MIN_TIMING_SAMPLES,
  type DedicatedEnvironmentManifest,
} from "./dedicated-benchmarks-types.ts";
import { runNamedWorkload } from "./performance-budgets-workloads.ts";

export { NamedPerformanceFailure } from "./performance-budgets-gate.ts";

export const NAMED_PERFORMANCE_WORKLOADS = Object.freeze([
  "no-op",
  "one-cell",
  "rows-1k",
  "rows-10k",
  "long-editor",
  "stream-append",
  "markdown-stream",
  "editor",
  "virtualized-10k",
  "idle",
  "stream",
  "parser-flood",
  "partial-writer",
] as const);

export type NamedPerformanceWorkload = (typeof NAMED_PERFORMANCE_WORKLOADS)[number];

/** Every named path is release-required; dedicated runs cannot omit a surface. */
export const NAMED_PERFORMANCE_REQUIRED_WORKLOADS = Object.freeze([
  ...NAMED_PERFORMANCE_WORKLOADS,
] as const);

export type NamedPerformanceRequiredWorkload =
  (typeof NAMED_PERFORMANCE_REQUIRED_WORKLOADS)[number];

export interface NamedPerformanceThreshold {
  readonly p95Micros?: number;
  readonly cpuP95Micros?: number;
  readonly cpuMicros?: number;
  readonly rssBytes?: number;
  readonly queuePeak?: number;
  readonly idleFrames?: number;
}

export type NamedPerformanceThresholdOutcome =
  | "within-threshold"
  | "over-threshold"
  | "not-measured";

export type NamedPerformanceGateOutcome = "blocked" | "passed" | "failed";

export const NAMED_PERFORMANCE_REQUIRED_METRICS = Object.freeze([
  "queuePeak",
  "idleFrames",
] as const);

export type NamedPerformanceMetricName = (typeof NAMED_PERFORMANCE_REQUIRED_METRICS)[number];

export interface NamedPerformanceDedicatedEvidence {
  readonly manifest: DedicatedEnvironmentManifest;
  readonly environmentId: string;
  readonly binding: Readonly<{ readonly artifactHash: string; readonly runtime: string }>;
}

/**
 * Initial product targets from the TypeScript performance section. They are
 * reported for comparison on local machines and enforced only with a
 * timing-gated dedicated environment.
 */
const makeThreshold = (p95Micros: number, cpuP95Micros = p95Micros) =>
  Object.freeze({ cpuP95Micros, p95Micros, rssBytes: 256 * 1024 * 1024 });
const NAMED_RENDER_THRESHOLD = makeThreshold(100_000);
const NAMED_VIRTUALIZED_THRESHOLD = makeThreshold(500_000);
export const NAMED_PERFORMANCE_THRESHOLDS: Readonly<
  Record<NamedPerformanceWorkload, NamedPerformanceThreshold>
> = Object.freeze({
  "no-op": makeThreshold(4_000, 10_000),
  "one-cell": makeThreshold(4_000, 8_000),
  "rows-1k": NAMED_RENDER_THRESHOLD,
  "rows-10k": NAMED_VIRTUALIZED_THRESHOLD,
  "long-editor": NAMED_RENDER_THRESHOLD,
  "stream-append": NAMED_RENDER_THRESHOLD,
  "markdown-stream": NAMED_RENDER_THRESHOLD,
  editor: makeThreshold(8_000, 33_000),
  "virtualized-10k": NAMED_VIRTUALIZED_THRESHOLD,
  idle: Object.freeze({ ...makeThreshold(500, 10_000), idleFrames: 0 }),
  stream: makeThreshold(33_000),
  "parser-flood": Object.freeze({
    p95Micros: 33_000,
    queuePeak: 2,
    rssBytes: 256 * 1024 * 1024,
  }),
  "partial-writer": Object.freeze({ p95Micros: 33_000, queuePeak: 2, rssBytes: 256 * 1024 * 1024 }),
});

export const DEDICATED_PERFORMANCE_WORKLOADS = Object.freeze([
  ...NAMED_PERFORMANCE_WORKLOADS,
] as const);

export type DedicatedPerformanceWorkload = (typeof DEDICATED_PERFORMANCE_WORKLOADS)[number];

export interface NamedPerformanceMetrics {
  readonly operations: number;
  readonly queuePeak?: number;
  readonly bytes: number;
  readonly acceptedBytes?: number;
  readonly editorCommands?: number;
  readonly events?: number;
  readonly errors?: number;
  readonly frameCells?: number;
  readonly idleFrames?: number;
  readonly parserChunks?: number;
  readonly remainderBytes?: number;
  readonly renderPasses?: number;
  readonly writerCalls?: number;
}

/**
 * Raw observations emitted by a real workload. Required release counters are
 * derived from these observations instead of trusting a summary field from a
 * runner. Injected diagnostic runners may continue to provide summaries only.
 */
export interface NamedPerformanceMetricEvidence {
  readonly idleSchedulerSnapshots?: readonly NamedPerformanceSchedulerSnapshot[];
  readonly parserQueueSamples?: readonly number[];
  readonly writerSnapshots?: readonly NamedPerformanceWriterSnapshot[];
}

/** The scheduler state needed to count completed frames during an idle window. */
export interface NamedPerformanceSchedulerSnapshot {
  readonly lastCompletedBuildId: string | null;
}

/** The writer state needed to measure queued transaction pressure. */
export interface NamedPerformanceWriterSnapshot {
  readonly queuedTransactions: number;
}

/** Keep injected observations bounded so diagnostics cannot become an unbounded replay. */
export const MAX_NAMED_PERFORMANCE_SNAPSHOTS = 65_536;

/**
 * Count scheduler completions from adjacent snapshots. A stable build id is
 * idle; a changed non-null id is one observed completed frame.
 */
export function countIdleFramesFromSchedulerSnapshots(
  snapshots: readonly NamedPerformanceSchedulerSnapshot[],
): number {
  // A scheduler probe needs a completed baseline and at least one subsequent
  // observation. A lone build id can only report a fabricated zero.
  validateSnapshotCollection(snapshots, "scheduler", 2);
  let previous: string | null | undefined;
  let idleFrames = 0;
  for (const [index, snapshot] of snapshots.entries()) {
    if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new NamedPerformanceFailure(
        "named performance scheduler snapshot must be a plain object",
      );
    }
    const buildId = snapshot.lastCompletedBuildId;
    if (buildId !== null && (typeof buildId !== "string" || buildId.length === 0)) {
      throw new NamedPerformanceFailure(
        "named performance scheduler snapshot has an invalid build id",
      );
    }
    if (buildId === null && (index === 0 || previous !== undefined)) {
      throw new NamedPerformanceFailure(
        index === 0
          ? "named performance scheduler snapshot must include a completed baseline"
          : "named performance scheduler snapshot lost its completed baseline",
      );
    }
    if (previous !== undefined && buildId !== null && buildId !== previous) {
      idleFrames += 1;
    }
    previous = buildId;
  }
  return idleFrames;
}

/** Return the largest queued count after a writer baseline and follow-up. */
export function peakQueueFromWriterSnapshots(
  snapshots: readonly NamedPerformanceWriterSnapshot[],
): number {
  validateSnapshotCollection(snapshots, "writer", 2);
  let queuePeak = 0;
  for (const snapshot of snapshots) {
    if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      throw new NamedPerformanceFailure("named performance writer snapshot must be a plain object");
    }
    const queuedTransactions = snapshot.queuedTransactions;
    if (
      !Number.isSafeInteger(queuedTransactions) ||
      queuedTransactions < 0 ||
      queuedTransactions > MAX_NAMED_PERFORMANCE_METRIC
    ) {
      throw new NamedPerformanceFailure(
        "named performance writer snapshot has an invalid queue depth",
      );
    }
    queuePeak = Math.max(queuePeak, queuedTransactions);
  }
  return queuePeak;
}

function validateSnapshotCollection(
  snapshots: readonly unknown[],
  source: "parser" | "scheduler" | "writer",
  minimum: number,
): void {
  if (
    !Array.isArray(snapshots) ||
    snapshots.length < minimum ||
    snapshots.length > MAX_NAMED_PERFORMANCE_SNAPSHOTS
  ) {
    throw new NamedPerformanceFailure(
      `named performance ${source} snapshots need ${minimum} through ${MAX_NAMED_PERFORMANCE_SNAPSHOTS} observations`,
    );
  }
}

export interface NamedPerformanceExecution {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly metrics: NamedPerformanceMetrics;
  readonly metricEvidence?: NamedPerformanceMetricEvidence;
}

export interface NamedPerformanceOptions {
  /** A manifest-backed capability receipt; absent receipts never enable a gate. */
  readonly dedicatedEvidence?: NamedPerformanceDedicatedEvidence;
  /** Throw when the run cannot produce a passing dedicated gate. */
  readonly enforceThresholds?: boolean;
  readonly workloads?: readonly NamedPerformanceWorkload[];
  readonly samples?: number;
  readonly warmup?: number;
  /** Stricter comparison limits for a diagnostic or dedicated run. */
  readonly thresholds?: Partial<Record<NamedPerformanceWorkload, NamedPerformanceThreshold>>;
  /** Monotonic microseconds; defaults to performance.now for diagnostics. */
  readonly nowMicros?: () => number;
  /** Process CPU/RSS are sampled for diagnostics and dedicated gates. */
  readonly sampleResources?: boolean;
  /**
   * Diagnostic-only resource observations for hermetic callers. Dedicated
   * timing gates always require the owning process sampler.
   */
  readonly resourceSampler?: NamedPerformanceResourceSampler;
  /** Required matrix for a release-style gate; diagnostics may select a subset. */
  readonly requiredWorkloads?: readonly NamedPerformanceWorkload[];
  /** Metrics that every required workload must measure; missing values fail closed. */
  readonly requiredMetrics?: readonly NamedPerformanceMetricName[];
  /** Per-workload metric requirements for a release-style gate. */
  readonly requiredMetricsByWorkload?: Partial<
    Readonly<Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>>
  >;
  /**
   * Diagnostic-only runner override for hermetic hosts that inject scheduler
   * or writer snapshots. Injected runners never produce release evidence.
   */
  readonly runner?: NamedPerformanceRunner;
}

export interface NamedPerformanceMeasurement {
  readonly workloadId: NamedPerformanceWorkload;
  readonly variant: string;
  readonly samplesMicros: readonly number[];
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly p99Micros: number;
  readonly maxMicros: number;
  readonly cpuSamplesMicros: readonly number[];
  /** Null when process resource sampling was disabled for the run. */
  readonly cpuP95Micros: number | null;
  /** Null when process resource sampling was disabled for the run. */
  readonly cpuMicros: number | null;
  /** Peak absolute process RSS observed at sample boundaries; null when disabled. */
  readonly rssBytes: number | null;
  readonly queuePeak: number | null;
  readonly idleFrames: number | null;
  readonly metrics: NamedPerformanceMetrics;
  readonly correctnessHash: string;
  readonly threshold: NamedPerformanceThreshold;
  /** Diagnostic comparison only; it never makes this report a release gate. */
  readonly thresholdOutcome: NamedPerformanceThresholdOutcome;
}

export interface NamedPerformanceReport {
  readonly revision: "0.1";
  readonly dedicatedHost: boolean;
  readonly thresholdsEnforced: boolean;
  readonly evidence: Readonly<{
    readonly artifactHash: string | null;
    readonly environmentId: string | null;
    readonly manifestHash: string | null;
    readonly status: "absent" | "untrusted" | "accepted";
  }>;
  readonly gate: Readonly<{
    readonly failures: number;
    readonly outcome: NamedPerformanceGateOutcome;
    readonly reason: string;
  }>;
  readonly timing: Readonly<{
    readonly status: "blocked" | "diagnostic" | "enforced";
    readonly source: "dedicated-monotonic-clock" | "performance.now" | "injected-monotonic-clock";
    readonly resources: "process" | "injected" | "disabled";
  }>;
  readonly correctnessHash: string;
  readonly measurements: readonly NamedPerformanceMeasurement[];
}

export type NamedPerformanceRunner = (
  workloadId: NamedPerformanceWorkload,
  nowMicros: PerformanceClock,
) => NamedPerformanceExecution | Promise<NamedPerformanceExecution>;

export function assertNamedPerformanceGate(report: NamedPerformanceReport): void {
  if (report.gate.outcome === "passed") return;
  throw new NamedPerformanceFailure(
    `named performance gate ${report.gate.outcome}: ${report.gate.reason}`,
  );
}

export type PerformanceClock = () => number;

export async function runNamedPerformanceBenchmarks(
  options: NamedPerformanceOptions = {},
): Promise<NamedPerformanceReport> {
  const workloads = normalizeWorkloads(options.workloads);
  const requiredWorkloads = resolveNamedPerformanceRequiredWorkloads(options);
  validateRequiredWorkloads(workloads, requiredWorkloads);
  const effectiveOptions =
    requiredWorkloads === options.requiredWorkloads ? options : { ...options, requiredWorkloads };
  const requiredMetricsByWorkload = resolveNamedPerformanceRequiredMetrics(effectiveOptions);
  const evidence = resolveNamedPerformanceEvidence(options.dedicatedEvidence);
  const samples = boundedCount(
    options.samples ?? (evidence.environment === null ? 3 : MIN_TIMING_SAMPLES),
    "samples",
    1,
    30,
  );
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 5);
  const resourceSampling = options.sampleResources ?? true;
  if (options.resourceSampler !== undefined && !resourceSampling) {
    throw new NamedPerformanceFailure("resource sampler requires resource sampling");
  }
  const thresholds = normalizeNamedPerformanceThresholds(
    options.thresholds,
    NAMED_PERFORMANCE_THRESHOLDS,
  );
  const source = options.nowMicros === undefined ? "performance.now" : "injected-monotonic-clock";
  const clock = monotonicClock(options.nowMicros ?? defaultNowMicros);
  const runner = options.runner ?? runNamedWorkload;
  const measurements: NamedPerformanceMeasurement[] = [];
  for (const workloadId of workloads) {
    measurements.push(
      await measureWorkload(
        workloadId,
        samples,
        warmup,
        runner,
        clock,
        resourceSampling,
        options.resourceSampler,
        requiredMetricsByWorkload[workloadId] ?? [],
        thresholds[workloadId] ?? NAMED_PERFORMANCE_THRESHOLDS[workloadId],
      ),
    );
  }
  const correctnessHash = sha256Text(
    serializeCanonicalJson(
      measurements.map((measurement) => ({
        correctnessHash: measurement.correctnessHash,
        metrics: metricsJson(measurement.metrics),
        variant: measurement.variant,
        workloadId: measurement.workloadId,
      })),
    ),
  );
  const thresholdFailures = measurements.filter(
    (measurement) => measurement.thresholdOutcome !== "within-threshold",
  );
  const gateBlockReason =
    options.runner === undefined
      ? namedPerformanceGateBlockReason(
          evidence.environment,
          effectiveOptions,
          samples,
          resourceSampling,
        )
      : "injected workload runners cannot produce dedicated timing evidence";
  const gateReady = options.runner === undefined && gateBlockReason === null;
  const gate = summarizeNamedPerformanceGate(
    evidence,
    gateReady,
    thresholdFailures,
    gateBlockReason,
  );
  const report = Object.freeze({
    correctnessHash,
    dedicatedHost: gateReady,
    evidence: Object.freeze({
      artifactHash: evidence.artifactHash,
      environmentId: evidence.environment?.environmentId ?? null,
      manifestHash: evidence.manifestHash,
      status: evidence.status,
    }),
    gate: Object.freeze(gate),
    measurements: Object.freeze(measurements),
    revision: "0.1" as const,
    thresholdsEnforced: gateReady,
    timing: Object.freeze({
      resources: resourceSampling
        ? options.resourceSampler === undefined
          ? ("process" as const)
          : ("injected" as const)
        : ("disabled" as const),
      source: gateReady ? "dedicated-monotonic-clock" : source,
      status: gateReady
        ? ("enforced" as const)
        : evidence.environment === null
          ? ("diagnostic" as const)
          : ("blocked" as const),
    }),
  });
  if (options.enforceThresholds === true) assertNamedPerformanceGate(report);
  return report;
}

function resolveNamedPerformanceRequiredWorkloads(
  options: NamedPerformanceOptions,
): readonly NamedPerformanceWorkload[] | undefined {
  if (options.requiredWorkloads !== undefined) return options.requiredWorkloads;
  if (options.enforceThresholds !== true || options.dedicatedEvidence === undefined) {
    return undefined;
  }
  return NAMED_PERFORMANCE_REQUIRED_WORKLOADS;
}

async function measureWorkload(
  workloadId: NamedPerformanceWorkload,
  samples: number,
  warmup: number,
  runner: NamedPerformanceRunner,
  nowMicros: PerformanceClock,
  sampleResources: boolean,
  resourceSampler: NamedPerformanceResourceSampler | undefined,
  requiredMetrics: readonly NamedPerformanceMetricName[],
  threshold: NamedPerformanceThreshold,
): Promise<NamedPerformanceMeasurement> {
  for (let index = 0; index < warmup; index += 1) {
    await runWorkload(workloadId, runner, nowMicros, requiredMetrics, runner === runNamedWorkload);
  }
  const samplesMicros: number[] = [];
  const cpuSamplesMicros: number[] = [];
  let cpuMicros: number | null = sampleResources ? 0 : null;
  let rssBytes: number | null = null;
  let metricObservation: NamedPerformanceMetricObservation = {
    idleFrames: undefined,
    idleFramesObserved: true,
    queuePeak: undefined,
    queuePeakObserved: true,
  };
  let correctnessHash: string | undefined;
  let metrics: NamedPerformanceMetrics | undefined;
  let stableMetricsHash: string | undefined;
  let variant = "default";
  const readResources = resourceSampler ?? sampleNamedPerformanceResources;
  for (let index = 0; index < samples; index += 1) {
    const beforeResources = sampleResources
      ? readNamedPerformanceResourceSample(workloadId, readResources)
      : null;
    const started = nowMicros();
    const execution = await runWorkload(
      workloadId,
      runner,
      nowMicros,
      requiredMetrics,
      runner === runNamedWorkload,
    );
    const elapsed = nowMicros() - started;
    if (!Number.isFinite(elapsed) || elapsed < 0) {
      throw new NamedPerformanceFailure(`${workloadId} returned an invalid sample duration`);
    }
    samplesMicros.push(Math.round(elapsed));
    variant = execution.variant;
    metricObservation = observeNamedPerformanceMetricSample(metricObservation, execution.metrics);
    const currentHash = hashJson(execution.correctness);
    if (correctnessHash === undefined) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new NamedPerformanceFailure(`${workloadId} changed correctness across samples`);
    }
    const currentStableMetricsHash = hashJson(stableMetricsJson(execution.metrics));
    if (metrics === undefined) {
      metrics = execution.metrics;
      stableMetricsHash = currentStableMetricsHash;
    } else if (currentStableMetricsHash !== stableMetricsHash) {
      throw new NamedPerformanceFailure(`${workloadId} changed metrics across samples`);
    }
    if (sampleResources) {
      const afterResources = readNamedPerformanceResourceSample(workloadId, readResources);
      if (beforeResources === null) {
        throw new NamedPerformanceFailure(`${workloadId} has no resource baseline`);
      }
      const sampleCpu = afterResources.cpuMicros - beforeResources.cpuMicros;
      if (!Number.isSafeInteger(sampleCpu) || sampleCpu < 0) {
        throw new NamedPerformanceFailure(`${workloadId} returned an invalid CPU sample`);
      }
      const totalCpu = (cpuMicros ?? 0) + sampleCpu;
      if (!Number.isSafeInteger(totalCpu)) {
        throw new NamedPerformanceFailure(`${workloadId} returned an invalid CPU total`);
      }
      cpuMicros = totalCpu;
      cpuSamplesMicros.push(sampleCpu);
      rssBytes = Math.max(rssBytes ?? 0, beforeResources.rssBytes, afterResources.rssBytes);
    }
  }
  if (metrics === undefined) throw new NamedPerformanceFailure(`${workloadId} had no samples`);
  const observedMetrics = observedMetricsForSamples(metrics, metricObservation);
  const observedQueuePeak = metricObservation.queuePeakObserved
    ? metricObservation.queuePeak
    : undefined;
  const observedIdleFrames = metricObservation.idleFramesObserved
    ? metricObservation.idleFrames
    : undefined;
  const samplesValue = Object.freeze(samplesMicros);
  const cpuSamplesValue = Object.freeze(cpuSamplesMicros);
  const cpuP95Micros = sampleResources ? percentile(cpuSamplesValue, 0.95) : null;
  return Object.freeze({
    correctnessHash: correctnessHash ?? hashJson(null),
    cpuSamplesMicros: cpuSamplesValue,
    cpuP95Micros,
    cpuMicros,
    maxMicros: percentile(samplesValue, 1),
    metrics: observedMetrics,
    p50Micros: percentile(samplesValue, 0.5),
    p95Micros: percentile(samplesValue, 0.95),
    p99Micros: percentile(samplesValue, 0.99),
    idleFrames: observedIdleFrames ?? null,
    queuePeak: observedQueuePeak ?? null,
    rssBytes,
    samplesMicros: samplesValue,
    threshold,
    thresholdOutcome: thresholdOutcome(
      threshold,
      cpuP95Micros,
      cpuMicros,
      percentile(samplesValue, 0.95),
      observedQueuePeak,
      observedMetrics,
      requiredMetrics,
      sampleResources,
      rssBytes,
    ),
    variant,
    workloadId,
  });
}

async function runWorkload(
  workloadId: NamedPerformanceWorkload,
  runner: NamedPerformanceRunner,
  nowMicros: PerformanceClock,
  requiredMetrics: readonly NamedPerformanceMetricName[],
  requireMetricEvidence: boolean,
): Promise<NamedPerformanceExecution> {
  try {
    const execution = normalizeExecutionMetricEvidence(
      workloadId,
      await runner(workloadId, nowMicros),
      requiredMetrics,
      requireMetricEvidence,
    );
    if (execution.variant.length === 0) throw new Error("runner returned an empty variant");
    if (
      execution.metrics.queuePeak !== undefined &&
      (execution.metrics.queuePeak < 0 || !Number.isSafeInteger(execution.metrics.queuePeak))
    ) {
      throw new Error("runner returned an invalid queue peak");
    }
    validateNamedPerformanceMetrics(execution.metrics);
    return execution;
  } catch (cause: unknown) {
    if (cause instanceof NamedPerformanceFailure) throw cause;
    const detail = cause instanceof Error ? cause.message : "unknown workload failure";
    throw new NamedPerformanceFailure(`${workloadId} failed: ${detail}`);
  }
}

function normalizeExecutionMetricEvidence(
  workloadId: NamedPerformanceWorkload,
  execution: NamedPerformanceExecution,
  requiredMetrics: readonly NamedPerformanceMetricName[],
  requireMetricEvidence: boolean,
): NamedPerformanceExecution {
  const evidence = execution.metricEvidence;
  const metrics = { ...execution.metrics };
  if (evidence?.idleSchedulerSnapshots !== undefined) {
    const idleFrames = countIdleFramesFromSchedulerSnapshots(evidence.idleSchedulerSnapshots);
    if (metrics.idleFrames !== undefined && metrics.idleFrames !== idleFrames) {
      throw new NamedPerformanceFailure(
        `${workloadId} reported idleFrames that differ from snapshots`,
      );
    }
    metrics.idleFrames = idleFrames;
  }
  if (evidence?.parserQueueSamples !== undefined) {
    const queuePeak = peakQueueFromWriterSnapshots(
      evidence.parserQueueSamples.map((queuedTransactions) => ({ queuedTransactions })),
    );
    if (metrics.queuePeak !== undefined && metrics.queuePeak !== queuePeak) {
      throw new NamedPerformanceFailure(
        `${workloadId} reported queuePeak that differs from samples`,
      );
    }
    metrics.queuePeak = queuePeak;
  }
  if (evidence?.writerSnapshots !== undefined) {
    const queuePeak = peakQueueFromWriterSnapshots(evidence.writerSnapshots);
    if (metrics.queuePeak !== undefined && metrics.queuePeak !== queuePeak) {
      throw new NamedPerformanceFailure(
        `${workloadId} reported queuePeak that differs from snapshots`,
      );
    }
    metrics.queuePeak = queuePeak;
  }
  for (const metric of requiredMetrics) {
    if (!isDefaultEvidenceMetric(workloadId, metric)) continue;
    const measured = metric === "idleFrames" ? metrics.idleFrames : metrics.queuePeak;
    const hasEvidence =
      metric === "idleFrames"
        ? evidence?.idleSchedulerSnapshots !== undefined
        : evidence?.parserQueueSamples !== undefined || evidence?.writerSnapshots !== undefined;
    if (requireMetricEvidence && (!hasEvidence || measured === undefined)) {
      throw new NamedPerformanceFailure(
        `${workloadId} did not provide raw observations for required ${metric}`,
      );
    }
  }
  return Object.freeze({
    ...execution,
    metrics: Object.freeze(metrics),
  });
}

function isDefaultEvidenceMetric(
  workloadId: NamedPerformanceWorkload,
  metric: NamedPerformanceMetricName,
): boolean {
  return (
    (workloadId === "idle" && metric === "idleFrames") ||
    ((workloadId === "parser-flood" || workloadId === "partial-writer") && metric === "queuePeak")
  );
}

function normalizeWorkloads(
  workloads: readonly NamedPerformanceWorkload[] | undefined,
): readonly NamedPerformanceWorkload[] {
  const selected = workloads ?? NAMED_PERFORMANCE_WORKLOADS;
  if (selected.length === 0 || selected.length > NAMED_PERFORMANCE_WORKLOADS.length) {
    throw new NamedPerformanceFailure(
      `workloads must contain one through ${NAMED_PERFORMANCE_WORKLOADS.length} entries`,
    );
  }
  const seen = new Set<NamedPerformanceWorkload>();
  for (const workload of selected) {
    if (!NAMED_PERFORMANCE_WORKLOADS.includes(workload)) {
      throw new NamedPerformanceFailure(`unsupported named workload ${workload}`);
    }
    if (seen.has(workload))
      throw new NamedPerformanceFailure(`duplicate named workload ${workload}`);
    seen.add(workload);
  }
  return Object.freeze([...selected]);
}

function boundedCount(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new NamedPerformanceFailure(
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function monotonicClock(read: PerformanceClock): PerformanceClock {
  let previous: number | undefined;
  return (): number => {
    const value = read();
    if (!Number.isFinite(value) || value < 0 || (previous !== undefined && value < previous)) {
      throw new NamedPerformanceFailure("clock must return finite monotonic microseconds");
    }
    previous = value;
    return value;
  };
}

function defaultNowMicros(): number {
  return performance.now() * 1_000;
}

function percentile(values: readonly number[], ratio: number): number {
  const ordered = values.toSorted((left, right) => left - right);
  if (ordered.length === 0) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function thresholdOutcome(
  threshold: NamedPerformanceThreshold,
  cpuP95Micros: number | null,
  cpuMicros: number | null,
  p95Micros: number,
  queuePeak: number | undefined,
  metrics: NamedPerformanceMetrics,
  requiredMetrics: readonly NamedPerformanceMetricName[],
  sampleResources: boolean,
  rssBytes: number | null,
): NamedPerformanceThresholdOutcome {
  if (requiredMetrics.some((metric) => !hasMeasuredNamedPerformanceMetric(metrics, metric))) {
    return "not-measured";
  }
  if (threshold.p95Micros !== undefined && p95Micros > threshold.p95Micros) {
    return "over-threshold";
  }
  if (threshold.cpuP95Micros !== undefined) {
    if (!sampleResources || cpuP95Micros === null) return "not-measured";
    if (cpuP95Micros > threshold.cpuP95Micros) return "over-threshold";
  }
  if (threshold.cpuMicros !== undefined) {
    if (!sampleResources || cpuMicros === null) return "not-measured";
    if (cpuMicros > threshold.cpuMicros) return "over-threshold";
  }
  if (threshold.rssBytes !== undefined) {
    if (!sampleResources || rssBytes === null) return "not-measured";
    if (rssBytes > threshold.rssBytes) return "over-threshold";
  }
  if (threshold.queuePeak !== undefined) {
    if (queuePeak === undefined) return "not-measured";
    if (queuePeak > threshold.queuePeak) return "over-threshold";
  }
  if (threshold.idleFrames !== undefined) {
    if (metrics.idleFrames === undefined) return "not-measured";
    if (metrics.idleFrames > threshold.idleFrames) return "over-threshold";
  }
  return "within-threshold";
}

function validateRequiredWorkloads(
  selected: readonly NamedPerformanceWorkload[],
  required: readonly NamedPerformanceWorkload[] | undefined,
): void {
  if (required === undefined) return;
  if (required.length === 0 || required.length > NAMED_PERFORMANCE_WORKLOADS.length) {
    throw new NamedPerformanceFailure("required workloads must contain at least one workload");
  }
  const seen = new Set<NamedPerformanceWorkload>();
  for (const workload of required) {
    if (!NAMED_PERFORMANCE_WORKLOADS.includes(workload)) {
      throw new NamedPerformanceFailure(`unsupported required workload ${workload}`);
    }
    if (seen.has(workload)) {
      throw new NamedPerformanceFailure(`duplicate required workload ${workload}`);
    }
    seen.add(workload);
    if (!selected.includes(workload)) {
      throw new NamedPerformanceFailure(`required workload ${workload} is not selected`);
    }
  }
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}
