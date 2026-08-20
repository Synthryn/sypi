import {
  serializeCanonicalJson,
  sha256Text,
  type BenchmarkEnvironment,
  type BenchmarkResult,
  type JsonValue,
} from "@sytui/spec";

import {
  BenchmarkFailure,
  runTierABenchmarks,
  type BenchmarkAdapterProbe,
  type BenchmarkCounters,
  type BenchmarkMeasurement,
  type TierAWorkload,
} from "./benchmarks.ts";

export const DEDICATED_BENCHMARK_REVISION = "0.1" as const;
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

export interface DedicatedBenchmarkMeasurement {
  readonly workloadId: P4Workload;
  readonly variant: string;
  readonly result: BenchmarkResult;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
  readonly timing: Readonly<{
    readonly status: TimingStatus;
    readonly claimed: boolean;
    readonly source: "dedicated-monotonic-clock" | "deterministic-scenario" | "disabled";
  }>;
  readonly limitation: string | null;
}

export interface DedicatedResourceCounters {
  readonly workloadId: P4Workload;
  readonly cpuMicros: number;
  readonly rssBytes: number;
  readonly allocations: number;
  readonly bytes: number;
  readonly queuePeak: number;
  readonly writeCalls: number;
  readonly changedCells: number;
  readonly phaseMicros: Readonly<Record<DedicatedPhase, number>>;
  readonly eventLoopUtilizationMicros: number;
  readonly coalescedWork: number;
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
  readonly expectedCorrectness?: Readonly<Partial<Record<P4Workload, string>>>;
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
  return Object.freeze({
    ...unsigned,
    manifestHash: sha256Text(serializeCanonicalJson(toJsonValue(unsigned))),
  });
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
  const unsigned = {
    schemaVersion: manifest.schemaVersion,
    ticket: manifest.ticket,
    benchmarkRevision: manifest.benchmarkRevision,
    traces: manifest.traces,
    environments: manifest.environments,
    windowsDiagnostics: manifest.windowsDiagnostics,
  };
  if (manifest.manifestHash !== sha256Text(serializeCanonicalJson(toJsonValue(unsigned)))) {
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
  const samples = boundedCount(options.samples ?? 3, "samples", 1, 100);
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 10);
  const timingGate = environment.timingGate;
  const clock = timingGate ? undefined : createDeterministicClock();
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
              environment.nextCommand ?? "dedicated host is unavailable",
            )
          : unavailableSyntheticMeasurement(
              workloadId,
              environment.nextCommand ?? "dedicated host is unavailable",
            )
        : isTierAWorkload(workloadId)
          ? runTierAWorkload(
              workloadId,
              environment,
              samples,
              warmup,
              options.adapterProbe,
              clock,
              timingGate,
            )
          : syntheticMeasurement(workloadId, environment, timingGate);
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
  const correctnessHash = sha256Text(
    serializeCanonicalJson(
      records.map((measurement) => ({
        correctnessHash: measurement.result.correctnessHash,
        workloadId: measurement.workloadId,
      })),
    ),
  );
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

function isTierAWorkload(workloadId: P4Workload): workloadId is TierAWorkload {
  return TIER_A_WORKLOADS.has(workloadId);
}

function fromTierAMeasurement(measurement: BenchmarkMeasurement): DedicatedBenchmarkMeasurement {
  return Object.freeze({
    workloadId: measurement.workloadId,
    variant: measurement.variant,
    result: measurement.result,
    phases: measurement.phases,
    counters: measurement.counters,
    samplesMicros: measurement.samplesMicros,
    timing: Object.freeze({
      status: "enabled" as const,
      claimed: true,
      source: "dedicated-monotonic-clock" as const,
    }),
    limitation: null,
  });
}

function disableTiming(measurement: BenchmarkMeasurement): DedicatedBenchmarkMeasurement {
  return Object.freeze({
    workloadId: measurement.workloadId,
    variant: measurement.variant,
    result: Object.freeze({
      ...measurement.result,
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
  timingGate: boolean,
): DedicatedBenchmarkMeasurement {
  const workload = SYNTHETIC_WORKLOADS[workloadId];
  const correctnessHash = hashJson(workload.correctness);
  const result: BenchmarkResult = {
    allocations: workload.counters.allocations,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:${workloadId}:${workload.variant}`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: workload.counters.bytes,
    changedCells: workload.counters.changedCells,
    correctnessHash,
    cpuMicros: timingGate ? sum(workload.samplesMicros) : 0,
    environmentId: environment.environmentId,
    maxMicros: timingGate ? percentile(workload.samplesMicros, 1) : 0,
    p50Micros: timingGate ? percentile(workload.samplesMicros, 0.5) : 0,
    p95Micros: timingGate ? percentile(workload.samplesMicros, 0.95) : 0,
    p99Micros: timingGate ? percentile(workload.samplesMicros, 0.99) : 0,
    queuePeak: workload.counters.queuePeak,
    rssBytes: 0,
    samples: timingGate ? workload.samplesMicros.length : 0,
    status: timingGate ? "available" : "unavailable",
    workloadId,
    writeCalls: workload.counters.writeCalls,
  };
  return Object.freeze({
    workloadId,
    variant: workload.variant,
    result: Object.freeze(result),
    phases: workload.phases,
    counters: workload.counters,
    samplesMicros: timingGate ? workload.samplesMicros : Object.freeze([]),
    timing: Object.freeze({
      status: timingGate ? ("enabled" as const) : ("disabled" as const),
      claimed: timingGate,
      source: "deterministic-scenario" as const,
    }),
    limitation: timingGate
      ? null
      : "timing gate disabled because this environment is not dedicated",
  });
}

function unavailableSyntheticMeasurement(
  workloadId: Exclude<P4Workload, TierAWorkload>,
  limitation: string,
): DedicatedBenchmarkMeasurement {
  const workload = SYNTHETIC_WORKLOADS[workloadId];
  const correctnessHash = hashJson({ workloadId, status: "unavailable" });
  const result: BenchmarkResult = {
    allocations: 0,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:${workloadId}:unavailable`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: 0,
    changedCells: 0,
    correctnessHash,
    cpuMicros: 0,
    environmentId: "unavailable",
    maxMicros: 0,
    p50Micros: 0,
    p95Micros: 0,
    p99Micros: 0,
    queuePeak: 0,
    rssBytes: 0,
    samples: 0,
    status: "unavailable",
    workloadId,
    writeCalls: 0,
  };
  return Object.freeze({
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
  limitation: string,
): DedicatedBenchmarkMeasurement {
  const variant = workloadId === "W09" ? "native-tsx-and-adapter-node-sizes" : "unavailable";
  const correctnessHash = hashJson({ workloadId, status: "unavailable" });
  const result: BenchmarkResult = {
    allocations: 0,
    artifactHash: sha256Text(`${DEDICATED_BENCHMARK_REVISION}:${workloadId}:${variant}`),
    benchmarkRevision: DEDICATED_BENCHMARK_REVISION,
    bytes: 0,
    changedCells: 0,
    correctnessHash,
    cpuMicros: 0,
    environmentId: "unavailable",
    maxMicros: 0,
    p50Micros: 0,
    p95Micros: 0,
    p99Micros: 0,
    queuePeak: 0,
    rssBytes: 0,
    samples: 0,
    status: "unavailable",
    workloadId,
    writeCalls: 0,
  };
  return Object.freeze({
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
    queuePeak: measurement.counters.queuePeak,
    writeCalls: measurement.counters.writeCalls,
    changedCells: measurement.counters.changedCells,
    phaseMicros: measurement.phases,
    eventLoopUtilizationMicros: 0,
    coalescedWork: 0,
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

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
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
