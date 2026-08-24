import type { JsonValue } from "@sytui/spec";

export const SOAK_BENCHMARK_REVISION = "0.1" as const;
export const SOAK_BENCHMARK_SCHEMA_VERSION = 1 as const;
export const SOAK_WORKLOADS = Object.freeze([
  "stream-32k",
  "virtual-scroll-1m",
  "pointer-flood",
  "resize-storm",
  "repeat-render",
  "large-document",
] as const);

export type SoakWorkload = (typeof SOAK_WORKLOADS)[number];
export type SoakClockSource =
  | "dedicated-monotonic-clock"
  | "injected-monotonic-clock"
  | "process-monotonic-clock";
export type SoakResourceSource = "process-memory-usage" | "injected-resource-sampler";

export interface SoakThreshold {
  readonly p95Micros: number;
  readonly maxMicros: number;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly retainedItems: number;
  readonly queuePeak: number;
  readonly gcPauseMicros?: number;
}

export interface SoakResourceSample {
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly gcPauseMicros?: number;
}

export interface SoakProvenance {
  readonly environmentId: string;
  readonly artifactHash: string;
  readonly sourcePaths: readonly string[];
  readonly route: Readonly<{
    readonly routeId: string;
    readonly routeHash: string;
  }>;
  readonly runtime: string;
  readonly clock: Readonly<{
    readonly source: SoakClockSource;
    readonly resolutionMicros: number;
    readonly wallClock: "excluded";
  }>;
  readonly resources: Readonly<{
    readonly source: SoakResourceSource;
    readonly gcObserved: boolean;
  }>;
  readonly dedicatedHost: boolean;
  readonly timingClaimed: boolean;
  readonly limitations: readonly string[];
}

export interface SoakMetrics {
  readonly operations: number;
  readonly bytes: number;
  readonly retainedItems: number;
  readonly sourceCalls: number;
  readonly queuePeak: number;
  readonly frames: number;
  readonly events: number;
  readonly rssBytes: number;
  readonly heapUsedBytes: number;
  readonly gcPauseMicros?: number;
}

export interface SoakExecution {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly metrics: SoakMetrics;
}

export type SoakMeasurementOutcome = "within-threshold" | "over-threshold" | "not-measured";

export interface SoakMeasurement {
  readonly workloadId: SoakWorkload;
  readonly variant: string;
  readonly samplesMicros: readonly number[];
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly maxMicros: number;
  readonly metrics: SoakMetrics;
  readonly correctnessHash: string;
  readonly threshold: SoakThreshold;
  readonly thresholdOutcome: SoakMeasurementOutcome;
}

export type SoakReportStatus = "diagnostic" | "blocked" | "passed" | "failed";

export interface SoakReport {
  readonly schemaVersion: typeof SOAK_BENCHMARK_SCHEMA_VERSION;
  readonly benchmarkRevision: typeof SOAK_BENCHMARK_REVISION;
  readonly ticket: "R1-06";
  readonly status: SoakReportStatus;
  readonly thresholdsEnforced: boolean;
  readonly provenance: SoakProvenance;
  readonly correctnessHash: string;
  readonly measurements: readonly SoakMeasurement[];
  readonly limitations: readonly string[];
}

export interface SoakOptions {
  readonly provenance: SoakProvenance;
  readonly workloads?: readonly SoakWorkload[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly enforceThresholds?: boolean;
  readonly thresholds?: Partial<Record<SoakWorkload, SoakThreshold>>;
  readonly nowMicros?: () => number;
  readonly sampleResources?: () => SoakResourceSample;
}

export interface SoakReceipt {
  readonly schemaVersion: typeof SOAK_BENCHMARK_SCHEMA_VERSION;
  readonly benchmarkRevision: typeof SOAK_BENCHMARK_REVISION;
  readonly ticket: "R1-06";
  readonly status: "passed";
  readonly provenance: SoakProvenance;
  readonly correctnessHash: string;
  readonly measurements: readonly SoakMeasurement[];
  readonly receiptHash: string;
}

export class SoakBenchmarkFailure extends Error {
  readonly code:
    | "SYTUI_SOAK_INVALID_RUN"
    | "SYTUI_SOAK_CLOCK_FAILED"
    | "SYTUI_SOAK_RESOURCE_FAILED"
    | "SYTUI_SOAK_CORRECTNESS_MISMATCH"
    | "SYTUI_SOAK_WORKLOAD_FAILED";

  constructor(code: SoakBenchmarkFailure["code"], message: string) {
    super(message);
    this.name = "SoakBenchmarkFailure";
    this.code = code;
  }
}
