import type { BenchmarkEnvironment, BenchmarkResult, JsonValue } from "@sytui/spec";

import type { BenchmarkAdapterProbe, BenchmarkCounters } from "./benchmarks.ts";

export const DEDICATED_BENCHMARK_REVISION = "0.1" as const;
export const MIN_TIMING_SAMPLES = 30 as const;
export const P4_WORKLOADS = Object.freeze([
  "W00",
  "W01",
  "W02",
  "W03",
  "W04",
  "W05",
  "W06",
  "W07",
  "W08",
  "W09",
  "W10",
  "W11",
] as const);
export type P4Workload = (typeof P4_WORKLOADS)[number];

export const P4_VARIANTS: Readonly<Record<P4Workload, string>> = Object.freeze({
  W00: "empty-shell",
  W01: "navbar-sidebar-panel-modal-focus-pointer",
  W02: "5k-retained-tree-mutation-sweep",
  W03: "100k-fixed-and-variable-virtualized-rows",
  W04: "ascii-cjk-combining-emoji-zwj-indic-controls",
  W05: "resize-storm-20-to-240-columns-200-events-per-second",
  W06: "one-byte-and-high-rate-streaming-markdown",
  W07: "overlays-transparency-clipping-scrolling-wide-spans-focus-trap",
  W08: "no-op-one-cell-one-row-sparse-full-across-routes",
  W09: "native-tsx-and-adapter-node-sizes",
  W10: "short-write-failure-offsets-resize-reconnect",
  W11: "idle-and-endurance-no-animation-bounded-logs",
});

export interface DedicatedBenchmarkCase {
  readonly caseId: string;
  readonly cardinality: number;
}

export const P4_CASES: Readonly<Record<P4Workload, readonly DedicatedBenchmarkCase[]>> =
  Object.freeze({
    W00: Object.freeze([{ caseId: "cold-empty-shell", cardinality: 1 }]),
    W01: Object.freeze([
      { caseId: "cold-100", cardinality: 100 },
      { caseId: "warm-1000", cardinality: 1_000 },
    ]),
    W02: Object.freeze([
      { caseId: "mutation-0-percent", cardinality: 0 },
      { caseId: "mutation-1-percent", cardinality: 1 },
      { caseId: "mutation-10-percent", cardinality: 10 },
      { caseId: "mutation-100-percent", cardinality: 100 },
    ]),
    W03: Object.freeze([
      { caseId: "fixed-height", cardinality: 100_000 },
      { caseId: "variable-height", cardinality: 100_000 },
    ]),
    W04: Object.freeze([
      { caseId: "ascii", cardinality: 1 },
      { caseId: "cjk", cardinality: 1 },
      { caseId: "combining", cardinality: 1 },
      { caseId: "indic", cardinality: 1 },
      { caseId: "emoji-zwj", cardinality: 1 },
      { caseId: "mixed-bidi", cardinality: 1 },
      { caseId: "ambiguous-width", cardinality: 1 },
    ]),
    W05: Object.freeze([
      { caseId: "20-columns", cardinality: 20 },
      { caseId: "240-columns", cardinality: 240 },
      { caseId: "200-events-per-second", cardinality: 200 },
    ]),
    W06: Object.freeze([
      { caseId: "one-byte", cardinality: 1 },
      { caseId: "high-rate-markdown", cardinality: 1_000_000 },
    ]),
    W07: Object.freeze([
      { caseId: "overlays", cardinality: 1 },
      { caseId: "transparency", cardinality: 1 },
      { caseId: "clipping", cardinality: 1 },
      { caseId: "scrolling", cardinality: 1 },
      { caseId: "wide-spans", cardinality: 1 },
      { caseId: "focus-traps", cardinality: 1 },
    ]),
    W08: Object.freeze([
      { caseId: "no-op", cardinality: 0 },
      { caseId: "one-cell", cardinality: 1 },
      { caseId: "one-row", cardinality: 1 },
      { caseId: "sparse", cardinality: 1 },
      { caseId: "full", cardinality: 1 },
    ]),
    W09: Object.freeze([
      { caseId: "tsx-100", cardinality: 100 },
      { caseId: "tsx-1000", cardinality: 1_000 },
      { caseId: "tsx-10000", cardinality: 10_000 },
      { caseId: "adapter-100", cardinality: 100 },
      { caseId: "adapter-1000", cardinality: 1_000 },
      { caseId: "adapter-10000", cardinality: 10_000 },
    ]),
    W10: Object.freeze([
      { caseId: "short-write", cardinality: 1 },
      { caseId: "failure-at-every-offset", cardinality: 1 },
      { caseId: "resize-during-write", cardinality: 1 },
      { caseId: "reconnect", cardinality: 1 },
    ]),
    W11: Object.freeze([
      { caseId: "idle", cardinality: 1 },
      { caseId: "endurance", cardinality: 1 },
    ]),
  });

export const DEDICATED_PHASES = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
  "adapter",
] as const);

export type DedicatedPhase = (typeof DEDICATED_PHASES)[number];
export type TimingStatus = "enabled" | "disabled";
export type Availability = "available" | "conditional" | "unavailable";

export interface DedicatedRoute {
  readonly routeId: string;
  readonly topology: string;
  readonly routeHash: string;
}

export interface DedicatedClock {
  readonly source: "monotonic";
  readonly unit: "microseconds";
  readonly wallClock: "excluded";
  readonly resolutionMicros: number | null;
  readonly traces: "disabled";
}

export interface DedicatedEnvironment extends BenchmarkEnvironment {
  readonly availability: Availability;
  readonly dedicatedHost: boolean;
  readonly timingGate: boolean;
  readonly allocator: string;
  readonly thermalPolicy: string;
  readonly route: DedicatedRoute;
  readonly clockMetadata: DedicatedClock;
  readonly limitations: readonly string[];
  readonly nextCommand: string | null;
}

export interface DedicatedEnvironmentInput {
  readonly environment: BenchmarkEnvironment;
  readonly availability: Availability;
  readonly dedicatedHost: boolean;
  readonly timingGate: boolean;
  readonly allocator: string;
  readonly thermalPolicy: string;
  readonly route: DedicatedRoute;
  readonly clockMetadata?: Partial<DedicatedClock>;
  readonly limitations?: readonly string[];
  readonly nextCommand?: string | null;
}

export interface WindowsDiagnostic {
  readonly platform: "windows-x64";
  readonly availability: Availability;
  readonly correctness: "available" | "unavailable";
  readonly performance: "available" | "unavailable";
  readonly source: string;
  readonly limitations: readonly string[];
  readonly nextCommand: string;
}

export interface DedicatedEnvironmentManifest {
  readonly schemaVersion: 1;
  readonly ticket: "P4-04";
  readonly benchmarkRevision: typeof DEDICATED_BENCHMARK_REVISION;
  readonly traces: Readonly<{
    readonly enabled: false;
    readonly timingGate: false;
    readonly reason: string;
  }>;
  readonly environments: readonly DedicatedEnvironment[];
  readonly windowsDiagnostics: WindowsDiagnostic;
  readonly manifestHash: string;
}

export type UnsignedDedicatedEnvironmentManifest = Omit<
  DedicatedEnvironmentManifest,
  "manifestHash"
>;

export interface DedicatedBenchmarkMeasurement {
  readonly workloadId: P4Workload;
  readonly variant: string;
  readonly result: DedicatedBenchmarkResult;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
  readonly cases: readonly DedicatedBenchmarkCase[];
  readonly caseResults: readonly DedicatedCaseResult[];
  readonly timing: Readonly<{
    readonly status: TimingStatus;
    readonly claimed: boolean;
    readonly source: "dedicated-monotonic-clock" | "deterministic-scenario" | "disabled";
  }>;
  readonly limitation: string | null;
}

export interface DedicatedBenchmarkResult extends BenchmarkResult {
  readonly variant: string;
}

export interface DedicatedCaseResult {
  readonly caseId: string;
  readonly cardinality: number;
  readonly status: "available" | "failed" | "unavailable";
  readonly correctnessHash: string;
  readonly samplesMicros: readonly number[];
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly p99Micros: number;
  readonly maxMicros: number;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly cpuMicros: number;
  readonly rssBytes: number;
  readonly eventLoopUtilizationMicros: number;
  readonly coalescedWork: number;
  readonly timing: Readonly<{
    readonly status: TimingStatus;
    readonly claimed: boolean;
    readonly source: "dedicated-monotonic-clock" | "deterministic-scenario" | "disabled";
  }>;
}

export interface DedicatedCaseResource {
  readonly caseId: string;
  readonly cardinality: number;
  readonly allocations: number;
  readonly bytes: number;
  readonly cellsScanned: number;
  readonly changedCells: number;
  readonly nodesVisited: number;
  readonly queuePeak: number;
  readonly writeCalls: number;
  readonly cpuMicros: number;
  readonly rssBytes: number;
  readonly eventLoopUtilizationMicros: number;
  readonly coalescedWork: number;
  readonly phaseMicros: Readonly<Record<DedicatedPhase, number>>;
}

export interface DedicatedResourceCounters {
  readonly workloadId: P4Workload;
  readonly cpuMicros: number;
  readonly rssBytes: number;
  readonly allocations: number;
  readonly bytes: number;
  readonly cellsScanned: number;
  readonly nodesVisited: number;
  readonly queuePeak: number;
  readonly writeCalls: number;
  readonly changedCells: number;
  readonly phaseMicros: Readonly<Record<DedicatedPhase, number>>;
  readonly eventLoopUtilizationMicros: number;
  readonly coalescedWork: number;
  readonly cases: readonly DedicatedBenchmarkCase[];
  readonly caseResources: readonly DedicatedCaseResource[];
}

export interface DedicatedBenchmarkReport {
  readonly schemaVersion: 1;
  readonly ticket: "P4-04";
  readonly benchmarkRevision: typeof DEDICATED_BENCHMARK_REVISION;
  readonly status: "available" | "conditional" | "blocked";
  readonly environmentId: string;
  readonly manifestHash: string;
  readonly dedicatedHost: boolean;
  readonly timingGate: boolean;
  readonly tracesEnabled: false;
  readonly correctnessHash: string;
  readonly records: readonly DedicatedBenchmarkMeasurement[];
  readonly resourceCounters: readonly DedicatedResourceCounters[];
  readonly limitations: readonly string[];
  readonly rollback: Readonly<{
    readonly status: "not-needed";
    readonly baselineHash: string | null;
  }>;
}

export interface DedicatedBenchmarkOptions {
  readonly manifest: DedicatedEnvironmentManifest;
  readonly environmentId: string;
  readonly workloads?: readonly P4Workload[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly adapterProbe?: BenchmarkAdapterProbe;
  readonly caseRunner?: DedicatedCaseRunner;
  readonly implementation?: DedicatedImplementationBinding;
  readonly expectedCorrectness?: Readonly<Partial<Record<P4Workload, string>>>;
}

export interface DedicatedCaseExecution {
  readonly correctness: JsonValue;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
}

export type DedicatedCaseRunner = (
  workloadId: P4Workload,
  benchmarkCase: DedicatedBenchmarkCase,
) => DedicatedCaseExecution;

export interface DedicatedImplementationBinding {
  readonly implementationId: string;
  readonly implementationHash: string;
  readonly sourcePaths: readonly string[];
}

export class DedicatedBenchmarkFailure extends Error {
  readonly code:
    | "SYTUI_P4_04_INVALID_MANIFEST"
    | "SYTUI_P4_04_INVALID_RUN"
    | "SYTUI_P4_04_CORRECTNESS_MISMATCH"
    | "SYTUI_P4_04_WORKLOAD_FAILED";

  constructor(code: DedicatedBenchmarkFailure["code"], message: string) {
    super(message);
    this.name = "DedicatedBenchmarkFailure";
    this.code = code;
  }
}
