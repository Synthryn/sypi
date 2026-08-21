import { type JsonObject } from "@sytui/spec";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import {
  MAX_TRACE_ENTRIES,
  PROFILER_OPTION_KEYS,
  copyClosedDataRecord,
  diagnosticContext,
  diagnosticFailure,
  hashJson,
  isBoundedInteger,
  isObject,
  parseUint64,
} from "./diagnostics-shared.ts";
import type { ScenarioRunnerResult } from "./types.ts";

export type DiagnosticPhase =
  | "admission"
  | "replay"
  | "minimize"
  | "layout"
  | "unicode"
  | "transaction"
  | "inspection";

export const DIAGNOSTIC_PHASES: readonly DiagnosticPhase[] = Object.freeze([
  "admission",
  "replay",
  "minimize",
  "layout",
  "unicode",
  "transaction",
  "inspection",
]);

export interface PhaseProfilerOptions {
  readonly nowMicros?: () => string;
  readonly maxSpans?: number;
}

export interface ProfilerSpan {
  readonly id: number;
  readonly phase: DiagnosticPhase;
  readonly startedMicros: string;
}

export interface PhaseMeasurement {
  readonly phase: DiagnosticPhase;
  readonly calls: number;
  readonly durationMicros: string;
}

export interface PhaseProfile {
  readonly revision: "0.1";
  readonly measurements: readonly PhaseMeasurement[];
  readonly openSpanCount: number;
  readonly artifactHash: string;
}

export interface PhaseProfiler {
  readonly start: (phase: DiagnosticPhase) => ScenarioRunnerResult<ProfilerSpan>;
  readonly end: (span: unknown) => ScenarioRunnerResult<PhaseMeasurement>;
  readonly snapshot: () => PhaseProfile;
}

interface ActiveProfilerSpan {
  readonly phase: DiagnosticPhase;
  readonly startedMicros: string;
}

interface NormalizedPhaseProfilerOptions {
  readonly nowMicros: () => string;
  readonly maxSpans: unknown;
}

export function createPhaseProfiler(
  options: PhaseProfilerOptions = {},
): ScenarioRunnerResult<PhaseProfiler> {
  const normalizedOptions = normalizePhaseProfilerOptions(options);
  if (!normalizedOptions.ok) return normalizedOptions;
  const { nowMicros, maxSpans } = normalizedOptions.value;
  const open = new Map<object, ActiveProfilerSpan>();
  const totals = new Map<DiagnosticPhase, { calls: number; durationMicros: bigint }>();
  let nextId = 1;

  const start = (phase: DiagnosticPhase): ScenarioRunnerResult<ProfilerSpan> => {
    if (!DIAGNOSTIC_PHASES.includes(phase)) {
      return diagnosticFailure(
        "unknown profiler phase",
        "provide one of the published diagnostic phases",
        "diagnostics.doctor",
      );
    }
    if (
      typeof maxSpans !== "number" ||
      !isBoundedInteger(maxSpans, 1, MAX_TRACE_ENTRIES) ||
      open.size >= maxSpans
    ) {
      return scenarioFailure(
        "SYTUI_DIAGNOSTIC_INVALID",
        "unavailable",
        ["a bounded number of active profiler spans"],
        ["profiler span budget exhausted"],
        "close active spans or increase the bounded profiler limit",
        null,
        diagnosticContext("diagnostics.doctor"),
      );
    }
    const started = readMicros(nowMicros);
    if (!started.ok) return started;
    const span = Object.freeze({ id: nextId, phase, startedMicros: started.value });
    nextId += 1;
    open.set(span, { phase, startedMicros: started.value });
    return scenarioSuccess(span);
  };

  const end = (span: unknown): ScenarioRunnerResult<PhaseMeasurement> => {
    try {
      if (!isObject(span)) {
        return diagnosticFailure(
          "profiler span is malformed",
          "end the exact span returned by start",
          "diagnostics.doctor",
        );
      }
      const active = open.get(span);
      if (active === undefined) {
        return diagnosticFailure(
          "profiler span is not active",
          "end the exact span returned by start",
          "diagnostics.doctor",
        );
      }
      const finished = readMicros(nowMicros);
      if (!finished.ok) return finished;
      const duration = parseUint64(finished.value);
      const started = parseUint64(active.startedMicros);
      if (duration === null || started === null || duration < started) {
        return diagnosticFailure(
          "profiler clock moved backwards or returned an invalid value",
          "inject a monotonic uint64 microsecond clock",
          "diagnostics.doctor",
        );
      }
      open.delete(span);
      const previous = totals.get(active.phase) ?? { calls: 0, durationMicros: 0n };
      const measurement = Object.freeze({
        phase: active.phase,
        calls: previous.calls + 1,
        durationMicros: (previous.durationMicros + duration - started).toString(),
      });
      totals.set(active.phase, {
        calls: measurement.calls,
        durationMicros: BigInt(measurement.durationMicros),
      });
      return scenarioSuccess(measurement);
    } catch (cause: unknown) {
      return scenarioFailure(
        "SYTUI_DIAGNOSTIC_INVALID",
        "invalid-input",
        ["an exact immutable profiler span"],
        ["profiler span could not be read safely"],
        "end only a span returned by this profiler",
        null,
        diagnosticContext("diagnostics.doctor", cause),
      );
    }
  };

  const snapshot = (): PhaseProfile => {
    const measurements = DIAGNOSTIC_PHASES.map((phase) => {
      const total = totals.get(phase) ?? { calls: 0, durationMicros: 0n };
      return Object.freeze({
        phase,
        calls: total.calls,
        durationMicros: total.durationMicros.toString(),
      });
    });
    const artifact = {
      revision: "0.1",
      measurements,
      openSpanCount: open.size,
    } satisfies JsonObject;
    return Object.freeze({
      revision: "0.1",
      measurements: Object.freeze(measurements),
      openSpanCount: open.size,
      artifactHash: hashJson(artifact),
    });
  };

  return scenarioSuccess(Object.freeze({ start, end, snapshot }));
}

function normalizePhaseProfilerOptions(
  options: unknown,
): ScenarioRunnerResult<NormalizedPhaseProfilerOptions> {
  const copied = copyClosedDataRecord(options, PROFILER_OPTION_KEYS);
  if (copied === null) {
    return diagnosticFailure(
      "profiler options could not be read safely",
      "provide plain deterministic profiler options without accessors or proxy traps",
      "diagnostics.doctor",
    );
  }
  const nowMicros = copied.nowMicros;
  const maxSpans = copied.maxSpans;
  if (!isMicrosecondClock(nowMicros)) {
    return diagnosticFailure(
      "profiler requires an injected microsecond clock",
      "inject a deterministic monotonic uint64 microsecond clock",
      "diagnostics.doctor",
    );
  }
  const normalized: NormalizedPhaseProfilerOptions = Object.freeze({
    nowMicros,
    maxSpans: maxSpans ?? 1_024,
  });
  return scenarioSuccess(normalized);
}

function isMicrosecondClock(value: unknown): value is () => string {
  return typeof value === "function";
}

function readMicros(read: () => string): ScenarioRunnerResult<string> {
  try {
    const value = read();
    if (typeof value !== "string" || parseUint64(value) === null) {
      return diagnosticFailure(
        "profiler clock returned a non-uint64 value",
        "inject a monotonic uint64 microsecond clock",
        "diagnostics.doctor",
      );
    }
    return scenarioSuccess(value);
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_DIAGNOSTIC_INVALID",
      "unavailable",
      ["a readable profiler clock"],
      ["profiler clock threw"],
      "provide a deterministic clock that does not throw",
      null,
      diagnosticContext("diagnostics.doctor", cause),
    );
  }
}
