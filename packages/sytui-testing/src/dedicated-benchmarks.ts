import {
  serializeCanonicalJson,
  sha256Text,
  type BenchmarkEnvironment,
  type BenchmarkResult,
  type JsonValue,
} from "@sytui/spec";

import { performance } from "node:perf_hooks";

import {
  BenchmarkFailure,
  runTierABenchmarks,
  type BenchmarkAdapterProbe,
  type BenchmarkCounters,
  type BenchmarkMeasurement,
  type TierAWorkload,
} from "./benchmarks.ts";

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

type DedicatedPhase = (typeof DEDICATED_PHASES)[number];
type TimingStatus = "enabled" | "disabled";
type Availability = "available" | "conditional" | "unavailable";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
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

type UnsignedDedicatedEnvironmentManifest = Omit<DedicatedEnvironmentManifest, "manifestHash">;

// Manifests produced here are deeply immutable, so their constructor digest
// remains valid for later validation calls.
const CREATED_MANIFEST_HASHES = new WeakMap<DedicatedEnvironmentManifest, string>();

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

type MutableDedicatedPhases = Record<DedicatedPhase, number>;
type MutableDedicatedCounters = {
  -readonly [Key in keyof BenchmarkCounters]: BenchmarkCounters[Key];
};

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

interface SyntheticWorkload {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
}

const SYNTHETIC_WORKLOADS: Readonly<Record<"W05" | "W06" | "W10" | "W11", SyntheticWorkload>> =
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
    W06: syntheticWorkload(
      "one-byte-and-high-rate-streaming-markdown",
      {
        chunks: [1, 64, 512, 4_096],
        malformedUtf8: "rejected",
        boundedQueue: true,
      },
      { unicode: 400, composition: 300, interaction: 100 },
      {
        allocations: 512,
        bytes: 8_192,
        cellsScanned: 16_384,
        changedCells: 1_024,
        nodesVisited: 512,
        queuePeak: 2,
        writeCalls: 64,
      },
      [2_100, 2_200, 2_300],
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

export function createDedicatedEnvironment(input: DedicatedEnvironmentInput): DedicatedEnvironment {
  const clockMetadata: DedicatedClock = {
    source: "monotonic",
    unit: "microseconds",
    wallClock: "excluded",
    resolutionMicros: null,
    traces: "disabled",
    ...input.clockMetadata,
  };
  const limitations = [...(input.limitations ?? [])];
  const nextCommand = input.nextCommand ?? null;
  if (input.environment.environmentId.length === 0) invalidManifest("environmentId is empty");
  if (!SHA256_PATTERN.test(input.environment.routeHash)) {
    invalidManifest(`${input.environment.environmentId} has an invalid route hash`);
  }
  if (!SHA256_PATTERN.test(input.environment.artifactHash)) {
    invalidManifest(`${input.environment.environmentId} has an invalid artifact hash`);
  }
  if (input.route.routeHash !== input.environment.routeHash) {
    invalidManifest(`${input.environment.environmentId} route hash does not match the environment`);
  }
  if (input.timingGate && (!input.dedicatedHost || input.availability !== "available")) {
    invalidManifest(
      `${input.environment.environmentId} cannot enable timing without a dedicated available host`,
    );
  }
  if (input.timingGate && (limitations.length > 0 || nextCommand !== null)) {
    invalidManifest(`${input.environment.environmentId} has unresolved timing limitations`);
  }
  if (input.availability !== "available" && nextCommand === null) {
    invalidManifest(`${input.environment.environmentId} needs an executable next command`);
  }
  return Object.freeze({
    ...input.environment,
    availability: input.availability,
    dedicatedHost: input.dedicatedHost,
    timingGate: input.timingGate,
    allocator: input.allocator,
    thermalPolicy: input.thermalPolicy,
    route: Object.freeze({ ...input.route }),
    clockMetadata: Object.freeze(clockMetadata),
    limitations: Object.freeze(limitations),
    nextCommand,
  });
}

export function createDedicatedEnvironmentManifest(
  environments: readonly DedicatedEnvironmentInput[],
  windowsDiagnostics: WindowsDiagnostic,
  reason = "timing traces are disabled unless a manifest explicitly enables a dedicated-host gate",
): DedicatedEnvironmentManifest {
  if (environments.length === 0) invalidManifest("at least one benchmark environment is required");
  const normalized = environments.map(createDedicatedEnvironment);
  const ids = new Set<string>();
  for (const environment of normalized) {
    if (ids.has(environment.environmentId)) invalidManifest("environment IDs must be unique");
    ids.add(environment.environmentId);
  }
  if (windowsDiagnostics.platform !== "windows-x64") {
    invalidManifest("Windows diagnostics must use the windows-x64 identity");
  }
  const unsigned = {
    schemaVersion: 1 as const,
    ticket: "P4-04" as const,
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    traces: Object.freeze({ enabled: false as const, timingGate: false as const, reason }),
    environments: Object.freeze(normalized),
    windowsDiagnostics: Object.freeze({
      ...windowsDiagnostics,
      limitations: Object.freeze([...windowsDiagnostics.limitations]),
    }),
  };
  const manifestHash = hashManifest(unsigned);
  const manifest = Object.freeze({
    ...unsigned,
    manifestHash,
  });
  CREATED_MANIFEST_HASHES.set(manifest, manifestHash);
  return manifest;
}

export function validateDedicatedEnvironmentManifest(
  manifest: DedicatedEnvironmentManifest,
): Readonly<{ readonly ok: true; readonly value: DedicatedEnvironmentManifest }> {
  if (manifest.schemaVersion !== 1 || manifest.ticket !== "P4-04") {
    invalidManifest("manifest schema or ticket is unsupported");
  }
  if (manifest.traces.enabled || manifest.traces.timingGate) {
    invalidManifest("benchmark traces must remain disabled");
  }
  if (manifest.environments.length === 0) invalidManifest("manifest has no environments");
  for (const environment of manifest.environments) validateEnvironmentShape(environment);
  if (manifest.windowsDiagnostics.nextCommand.length === 0) {
    invalidManifest("Windows diagnostics need an executable next command");
  }
  if (manifest.manifestHash !== hashManifest(manifest)) {
    invalidManifest("manifest hash does not match pinned metadata");
  }
  return Object.freeze({ ok: true as const, value: manifest });
}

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
  const caseRunner = options.caseRunner;
  if (timingGate) {
    validateImplementationBinding(options.implementation, environment);
    if (caseRunner === undefined) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_INVALID_RUN",
        "timing-gated runs require an independent case runner for every canonical case",
      );
    }
  }
  const records: DedicatedBenchmarkMeasurement[] = [];
  const resourceCounters: DedicatedResourceCounters[] = [];
  const limitations = [...environment.limitations];
  if (!timingGate && environment.nextCommand !== null) limitations.push(environment.nextCommand);

  for (const workloadId of workloads) {
    const measurement =
      environment.availability === "unavailable"
        ? isTierAWorkload(workloadId)
          ? unavailableMeasurement(
              workloadId,
              environment.environmentId,
              environment.nextCommand ?? "dedicated host is unavailable",
            )
          : unavailableSyntheticMeasurement(
              workloadId,
              environment.environmentId,
              environment.nextCommand ?? "dedicated host is unavailable",
            )
        : isTierAWorkload(workloadId)
          ? timingGate
            ? runCaseBackedWorkload(workloadId, environment, samples, warmup, caseRunner)
            : runTierAWorkload(
                workloadId,
                environment,
                samples,
                warmup,
                options.adapterProbe,
                clock,
                timingGate,
              )
          : timingGate
            ? runCaseBackedWorkload(workloadId, environment, samples, warmup, caseRunner)
            : syntheticMeasurement(workloadId, environment);
    records.push(measurement);
    resourceCounters.push(toResourceCounters(measurement));
  }

  const expected = options.expectedCorrectness;
  if (expected !== undefined) {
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
  const correctnessHash = aggregateCorrectnessHash(records);
  const hasUnavailableRecord = records.some((record) => record.result.status === "unavailable");
  return Object.freeze({
    schemaVersion: 1,
    ticket: "P4-04",
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    status:
      timingGate && !hasUnavailableRecord
        ? "available"
        : timingGate
          ? "conditional"
          : environment.availability === "unavailable"
            ? "blocked"
            : "conditional",
    environmentId: environment.environmentId,
    manifestHash: options.manifest.manifestHash,
    dedicatedHost: environment.dedicatedHost,
    timingGate,
    tracesEnabled: false,
    correctnessHash,
    records: Object.freeze(records),
    resourceCounters: Object.freeze(resourceCounters),
    limitations: Object.freeze(limitations),
    rollback: Object.freeze({ status: "not-needed" as const, baselineHash: null }),
  });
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

function addPhaseTotals(
  target: MutableDedicatedPhases,
  source: Readonly<Record<DedicatedPhase, number>>,
): void {
  for (const phase of DEDICATED_PHASES) target[phase] += source[phase];
}

function addCounterTotals(target: MutableDedicatedCounters, source: BenchmarkCounters): void {
  target.allocations += source.allocations;
  target.bytes += source.bytes;
  target.cellsScanned += source.cellsScanned;
  target.changedCells += source.changedCells;
  target.nodesVisited += source.nodesVisited;
  target.queuePeak = Math.max(target.queuePeak, source.queuePeak);
  target.writeCalls += source.writeCalls;
}

function aggregateCaseCounters(caseResults: readonly DedicatedCaseResult[]): BenchmarkCounters {
  const counters = mutableCounters();
  for (const caseResult of caseResults) addCounterTotals(counters, caseResult.counters);
  return Object.freeze(counters);
}

function aggregateCasePhases(
  caseResults: readonly DedicatedCaseResult[],
): Readonly<Record<DedicatedPhase, number>> {
  const phases = mutablePhases();
  for (const caseResult of caseResults) addPhaseTotals(phases, caseResult.phases);
  return Object.freeze(phases);
}

function mutablePhases(): MutableDedicatedPhases {
  return {
    adapter: 0,
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
}

function mutableCounters(): MutableDedicatedCounters {
  return {
    allocations: 0,
    bytes: 0,
    cellsScanned: 0,
    changedCells: 0,
    nodesVisited: 0,
    queuePeak: 0,
    writeCalls: 0,
  };
}

function averagePhases(
  source: Readonly<Record<DedicatedPhase, number>>,
  samples: number,
): Readonly<Record<DedicatedPhase, number>> {
  const phases = mutablePhases();
  for (const phase of DEDICATED_PHASES) {
    phases[phase] = Math.max(0, Math.round(source[phase] / samples));
  }
  return Object.freeze(phases);
}

function averageCounters(source: BenchmarkCounters, samples: number): BenchmarkCounters {
  return Object.freeze({
    allocations: Math.max(0, Math.round(source.allocations / samples)),
    bytes: Math.max(0, Math.round(source.bytes / samples)),
    cellsScanned: Math.max(0, Math.round(source.cellsScanned / samples)),
    changedCells: Math.max(0, Math.round(source.changedCells / samples)),
    nodesVisited: Math.max(0, Math.round(source.nodesVisited / samples)),
    queuePeak: source.queuePeak,
    writeCalls: Math.max(0, Math.round(source.writeCalls / samples)),
  });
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

function fromTierAMeasurement(measurement: BenchmarkMeasurement): DedicatedBenchmarkMeasurement {
  const timing = Object.freeze({
    status: "enabled" as const,
    claimed: true,
    source: "dedicated-monotonic-clock" as const,
  });
  const samplesMicros = monotonicSamples(measurement.samplesMicros);
  return withCaseEvidence({
    workloadId: measurement.workloadId,
    variant: measurement.variant,
    result: Object.freeze({ ...measurement.result, variant: measurement.variant }),
    phases: measurement.phases,
    counters: measurement.counters,
    samplesMicros,
    timing,
    limitation: null,
  });
}

function disableTiming(measurement: BenchmarkMeasurement): DedicatedBenchmarkMeasurement {
  return withCaseEvidence({
    workloadId: measurement.workloadId,
    variant: measurement.variant,
    result: Object.freeze({
      ...measurement.result,
      variant: measurement.variant,
      status: "unavailable" as const,
      samples: 0,
      p50Micros: 0,
      p95Micros: 0,
      p99Micros: 0,
      maxMicros: 0,
      cpuMicros: 0,
      rssBytes: 0,
    }),
    phases: measurement.phases,
    counters: measurement.counters,
    samplesMicros: Object.freeze([]),
    timing: Object.freeze({
      status: "disabled" as const,
      claimed: false,
      source: "disabled" as const,
    }),
    limitation: "timing gate disabled because this environment is not dedicated",
  });
}

function syntheticMeasurement(
  workloadId: Exclude<P4Workload, TierAWorkload>,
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
  workloadId: Exclude<P4Workload, TierAWorkload>,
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

function toResourceCounters(measurement: DedicatedBenchmarkMeasurement): DedicatedResourceCounters {
  return Object.freeze({
    workloadId: measurement.workloadId,
    cpuMicros: measurement.result.cpuMicros,
    rssBytes: measurement.result.rssBytes,
    allocations: measurement.counters.allocations,
    bytes: measurement.counters.bytes,
    cellsScanned: measurement.counters.cellsScanned,
    nodesVisited: measurement.counters.nodesVisited,
    queuePeak: measurement.counters.queuePeak,
    writeCalls: measurement.counters.writeCalls,
    changedCells: measurement.counters.changedCells,
    phaseMicros: measurement.phases,
    eventLoopUtilizationMicros: 0,
    coalescedWork: 0,
    cases: measurement.cases,
    caseResources: Object.freeze(measurement.caseResults.map(toCaseResource)),
  });
}

interface MeasurementEvidenceInput {
  readonly workloadId: P4Workload;
  readonly variant: string;
  readonly result: DedicatedBenchmarkResult;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
  readonly timing: DedicatedBenchmarkMeasurement["timing"];
  readonly limitation: string | null;
}

function withCaseEvidence(input: MeasurementEvidenceInput): DedicatedBenchmarkMeasurement {
  const cases = P4_CASES[input.workloadId];
  const hasTimingEvidence =
    input.result.status === "available" &&
    input.timing.status === "enabled" &&
    input.timing.claimed &&
    input.samplesMicros.length >= MIN_TIMING_SAMPLES;
  // The Tier A runner currently reports one aggregate execution for each
  // workload. That execution cannot be attributed to multiple canonical
  // cases without making the same sample stream look independent. Keep the
  // aggregate timing claim only when the workload has exactly one case.
  const canAttributeTiming = hasTimingEvidence && cases.length === 1;
  const effectiveInput =
    hasTimingEvidence && !canAttributeTiming
      ? {
          ...input,
          result: Object.freeze({
            ...input.result,
            status: "unavailable" as const,
            samples: 0,
            p50Micros: 0,
            p95Micros: 0,
            p99Micros: 0,
            maxMicros: 0,
            cpuMicros: 0,
            rssBytes: 0,
          }),
          phases: emptyPhases(),
          counters: emptyCounters(),
          samplesMicros: Object.freeze([]),
          timing: Object.freeze({
            status: "disabled" as const,
            claimed: false,
            source: "disabled" as const,
          }),
          limitation:
            input.limitation ??
            "case-specific evidence is unavailable; aggregate workload timing is not claimed",
        }
      : input;
  const caseResults = cases.map((benchmarkCase) => {
    const available = canAttributeTiming;
    const samplesMicros = available ? effectiveInput.samplesMicros : [];
    const phases = available ? effectiveInput.phases : emptyPhases();
    const counters = available ? effectiveInput.counters : emptyCounters();
    const correctnessHash = hashJson(
      available
        ? {
            caseId: benchmarkCase.caseId,
            cardinality: benchmarkCase.cardinality,
            correctnessHash: effectiveInput.result.correctnessHash,
            workloadId: input.workloadId,
          }
        : {
            caseId: benchmarkCase.caseId,
            cardinality: benchmarkCase.cardinality,
            correctnessHash: effectiveInput.result.correctnessHash,
            status: "unavailable",
            workloadId: input.workloadId,
          },
    );
    return Object.freeze({
      caseId: benchmarkCase.caseId,
      cardinality: benchmarkCase.cardinality,
      status: available ? ("available" as const) : ("unavailable" as const),
      correctnessHash,
      samplesMicros: Object.freeze([...samplesMicros]),
      p50Micros: available ? percentile(samplesMicros, 0.5) : 0,
      p95Micros: available ? percentile(samplesMicros, 0.95) : 0,
      p99Micros: available ? percentile(samplesMicros, 0.99) : 0,
      maxMicros: available ? percentile(samplesMicros, 1) : 0,
      phases,
      counters,
      cpuMicros: available ? effectiveInput.result.cpuMicros : 0,
      rssBytes: available ? effectiveInput.result.rssBytes : 0,
      eventLoopUtilizationMicros: 0,
      coalescedWork: 0,
      timing: available
        ? effectiveInput.timing
        : Object.freeze({
            status: "disabled" as const,
            claimed: false,
            source: "disabled" as const,
          }),
    });
  });
  const normalizedResult = Object.freeze({
    ...effectiveInput.result,
    correctnessHash: aggregateCaseCorrectnessHash(caseResults),
  });
  return Object.freeze({
    ...effectiveInput,
    result: normalizedResult,
    cases: Object.freeze(cases),
    caseResults: Object.freeze(caseResults),
  });
}

function aggregateCaseCorrectnessHash(
  caseResults: readonly Pick<DedicatedCaseResult, "caseId" | "cardinality" | "correctnessHash">[],
): string {
  return hashJson(
    caseResults.map((caseResult) => ({
      caseId: caseResult.caseId,
      cardinality: caseResult.cardinality,
      correctnessHash: caseResult.correctnessHash,
    })),
  );
}

function aggregateCorrectnessHash(records: readonly DedicatedBenchmarkMeasurement[]): string {
  return hashJson(
    records.map((measurement) => ({
      correctnessHash: measurement.result.correctnessHash,
      workloadId: measurement.workloadId,
    })),
  );
}

function toCaseResource(caseResult: DedicatedCaseResult): DedicatedCaseResource {
  return Object.freeze({
    caseId: caseResult.caseId,
    cardinality: caseResult.cardinality,
    allocations: caseResult.counters.allocations,
    bytes: caseResult.counters.bytes,
    cellsScanned: caseResult.counters.cellsScanned,
    changedCells: caseResult.counters.changedCells,
    nodesVisited: caseResult.counters.nodesVisited,
    queuePeak: caseResult.counters.queuePeak,
    writeCalls: caseResult.counters.writeCalls,
    cpuMicros: caseResult.cpuMicros,
    rssBytes: caseResult.rssBytes,
    eventLoopUtilizationMicros: caseResult.eventLoopUtilizationMicros,
    coalescedWork: caseResult.coalescedWork,
    phaseMicros: caseResult.phases,
  });
}

function monotonicSamples(samples: readonly number[]): readonly number[] {
  if (samples.length < MIN_TIMING_SAMPLES) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      `timing-gated workloads require at least ${MIN_TIMING_SAMPLES} samples`,
    );
  }
  if (samples.some((sample) => !Number.isSafeInteger(sample) || sample < 0)) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "timing-gated samples must be non-negative integer microseconds",
    );
  }
  const ordered = [...samples];
  for (let position = 0; position < ordered.length; position += 1) {
    let smallest = position;
    for (let candidate = position + 1; candidate < ordered.length; candidate += 1) {
      if ((ordered[candidate] ?? 0) < (ordered[smallest] ?? 0)) smallest = candidate;
    }
    const value = ordered[position] ?? 0;
    ordered[position] = ordered[smallest] ?? 0;
    ordered[smallest] = value;
  }
  return Object.freeze(ordered);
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

function emptyPhases(): Readonly<Record<DedicatedPhase, number>> {
  return Object.freeze({
    admission: 0,
    layout: 0,
    unicode: 0,
    composition: 0,
    interaction: 0,
    adapter: 0,
  });
}

function emptyCounters(): BenchmarkCounters {
  return Object.freeze({
    allocations: 0,
    bytes: 0,
    cellsScanned: 0,
    changedCells: 0,
    nodesVisited: 0,
    queuePeak: 0,
    writeCalls: 0,
  });
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function hashManifest(
  manifest: UnsignedDedicatedEnvironmentManifest | DedicatedEnvironmentManifest,
): string {
  if ("manifestHash" in manifest) {
    const cached = CREATED_MANIFEST_HASHES.get(manifest);
    if (cached !== undefined) return cached;
  }
  return hashJson(
    toJsonValue({
      schemaVersion: manifest.schemaVersion,
      ticket: manifest.ticket,
      benchmarkRevision: manifest.benchmarkRevision,
      traces: manifest.traces,
      environments: manifest.environments,
      windowsDiagnostics: manifest.windowsDiagnostics,
    }),
  );
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("manifest contains a non-finite number");
    return value;
  }
  if (Array.isArray(value)) return Object.freeze(value.map((entry) => toJsonValue(entry)));
  if (typeof value === "object") {
    const object: { [key: string]: JsonValue } = {};
    for (const [key, entry] of Object.entries(value)) object[key] = toJsonValue(entry);
    return Object.freeze(object);
  }
  throw new Error("manifest contains a non-JSON value");
}

function percentile(values: readonly number[], ratio: number): number {
  const ordered = [...values];
  ordered.sort((left, right) => left - right);
  if (ordered.length === 0) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function validateWorkloads(workloads: readonly P4Workload[]): void {
  if (workloads.length === 0 || workloads.length > P4_WORKLOADS.length) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      `workloads must contain one through ${P4_WORKLOADS.length} entries`,
    );
  }
  const seen = new Set<P4Workload>();
  for (const workload of workloads) {
    if (!P4_WORKLOADS.includes(workload)) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_INVALID_RUN",
        `unsupported workload ${workload}`,
      );
    }
    if (seen.has(workload)) {
      throw new DedicatedBenchmarkFailure(
        "SYTUI_P4_04_INVALID_RUN",
        `workload ${workload} is duplicated`,
      );
    }
    seen.add(workload);
  }
}

function boundedCount(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function invalidManifest(message: string): never {
  throw new DedicatedBenchmarkFailure("SYTUI_P4_04_INVALID_MANIFEST", message);
}

function validateEnvironmentShape(environment: DedicatedEnvironment): void {
  if (!IDENTIFIER_PATTERN.test(environment.environmentId)) {
    invalidManifest(`${environment.environmentId} is not a valid environment identifier`);
  }
  if (
    !SHA256_PATTERN.test(environment.routeHash) ||
    !SHA256_PATTERN.test(environment.artifactHash)
  ) {
    invalidManifest(`${environment.environmentId} has an invalid pinned digest`);
  }
  if (environment.route.routeHash !== environment.routeHash) {
    invalidManifest(`${environment.environmentId} route metadata is not pinned to routeHash`);
  }
  if (
    environment.clockMetadata.source !== "monotonic" ||
    environment.clockMetadata.unit !== "microseconds" ||
    environment.clockMetadata.wallClock !== "excluded" ||
    environment.clockMetadata.traces !== "disabled"
  ) {
    invalidManifest(`${environment.environmentId} clock metadata permits an unsafe timing source`);
  }
  if (
    environment.timingGate &&
    (!environment.dedicatedHost || environment.availability !== "available")
  ) {
    invalidManifest(
      `${environment.environmentId} enables timing without a dedicated available host`,
    );
  }
  if (environment.availability !== "available" && environment.nextCommand === null) {
    invalidManifest(`${environment.environmentId} needs an executable next command`);
  }
}

function validateImplementationBinding(
  binding: DedicatedImplementationBinding | undefined,
  environment: DedicatedEnvironment,
): void {
  if (binding === undefined) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "timing-gated runs require an implementation binding",
    );
  }
  if (binding.implementationId.length === 0) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding requires implementationId",
    );
  }
  if (!SHA256_PATTERN.test(binding.implementationHash)) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding requires a SHA-256 implementationHash",
    );
  }
  if (binding.implementationHash !== environment.artifactHash) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding must match the environment artifactHash",
    );
  }
  if (
    binding.sourcePaths.length === 0 ||
    binding.sourcePaths.some(
      (sourcePath, index) => binding.sourcePaths.indexOf(sourcePath) !== index,
    ) ||
    binding.sourcePaths.some(
      (sourcePath) =>
        sourcePath.length === 0 ||
        sourcePath.startsWith("/") ||
        sourcePath.split("/").includes(".."),
    )
  ) {
    throw new DedicatedBenchmarkFailure(
      "SYTUI_P4_04_INVALID_RUN",
      "implementation binding requires unique repository-relative sourcePaths",
    );
  }
}
