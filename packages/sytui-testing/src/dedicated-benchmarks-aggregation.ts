import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

import type { BenchmarkCounters, BenchmarkMeasurement } from "./benchmarks.ts";
import {
  DEDICATED_PHASES,
  DedicatedBenchmarkFailure,
  MIN_TIMING_SAMPLES,
  P4_CASES,
  type DedicatedBenchmarkMeasurement,
  type DedicatedBenchmarkResult,
  type DedicatedCaseResource,
  type DedicatedCaseResult,
  type DedicatedPhase,
  type DedicatedResourceCounters,
  type P4Workload,
} from "./dedicated-benchmarks-types.ts";

type MutableDedicatedPhases = Record<DedicatedPhase, number>;
type MutableDedicatedCounters = {
  -readonly [Key in keyof BenchmarkCounters]: BenchmarkCounters[Key];
};

export function addPhaseTotals(
  target: MutableDedicatedPhases,
  source: Readonly<Record<DedicatedPhase, number>>,
): void {
  for (const phase of DEDICATED_PHASES) target[phase] += source[phase];
}

export function addCounterTotals(
  target: MutableDedicatedCounters,
  source: BenchmarkCounters,
): void {
  target.allocations += source.allocations;
  target.bytes += source.bytes;
  target.cellsScanned += source.cellsScanned;
  target.changedCells += source.changedCells;
  target.nodesVisited += source.nodesVisited;
  target.queuePeak = Math.max(target.queuePeak, source.queuePeak);
  target.writeCalls += source.writeCalls;
}

export function aggregateCaseCounters(
  caseResults: readonly DedicatedCaseResult[],
): BenchmarkCounters {
  const counters = mutableCounters();
  for (const caseResult of caseResults) addCounterTotals(counters, caseResult.counters);
  return Object.freeze(counters);
}

export function aggregateCasePhases(
  caseResults: readonly DedicatedCaseResult[],
): Readonly<Record<DedicatedPhase, number>> {
  const phases = mutablePhases();
  for (const caseResult of caseResults) addPhaseTotals(phases, caseResult.phases);
  return Object.freeze(phases);
}

export function mutablePhases(): MutableDedicatedPhases {
  return {
    adapter: 0,
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
}

export function mutableCounters(): MutableDedicatedCounters {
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

export function averagePhases(
  source: Readonly<Record<DedicatedPhase, number>>,
  samples: number,
): Readonly<Record<DedicatedPhase, number>> {
  const phases = mutablePhases();
  for (const phase of DEDICATED_PHASES) {
    phases[phase] = Math.max(0, Math.round(source[phase] / samples));
  }
  return Object.freeze(phases);
}

export function averageCounters(source: BenchmarkCounters, samples: number): BenchmarkCounters {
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
export function fromTierAMeasurement(
  measurement: BenchmarkMeasurement,
): DedicatedBenchmarkMeasurement {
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

export function disableTiming(measurement: BenchmarkMeasurement): DedicatedBenchmarkMeasurement {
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

export function toResourceCounters(
  measurement: DedicatedBenchmarkMeasurement,
): DedicatedResourceCounters {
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

export interface MeasurementEvidenceInput {
  readonly workloadId: P4Workload;
  readonly variant: string;
  readonly result: DedicatedBenchmarkResult;
  readonly phases: Readonly<Record<DedicatedPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
  readonly timing: DedicatedBenchmarkMeasurement["timing"];
  readonly limitation: string | null;
}

export function withCaseEvidence(input: MeasurementEvidenceInput): DedicatedBenchmarkMeasurement {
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

export function aggregateCaseCorrectnessHash(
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

export function aggregateCorrectnessHash(
  records: readonly DedicatedBenchmarkMeasurement[],
): string {
  return hashJson(
    records.map((measurement) => ({
      correctnessHash: measurement.result.correctnessHash,
      workloadId: measurement.workloadId,
    })),
  );
}

export function toCaseResource(caseResult: DedicatedCaseResult): DedicatedCaseResource {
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

export function monotonicSamples(samples: readonly number[]): readonly number[] {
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

export function emptyPhases(): Readonly<Record<DedicatedPhase, number>> {
  return Object.freeze({
    admission: 0,
    layout: 0,
    unicode: 0,
    composition: 0,
    interaction: 0,
    adapter: 0,
  });
}

export function emptyCounters(): BenchmarkCounters {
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

export function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}
export function percentile(values: readonly number[], ratio: number): number {
  const ordered = [...values];
  ordered.sort((left, right) => left - right);
  if (ordered.length === 0) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}
