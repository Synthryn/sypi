import {
  redactedCauseMetadata,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type JsonObject,
  type JsonValue,
  type TraceGap,
  type TraceRecord,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { isLoadedScenario, loadScenario } from "./scenario.ts";
import type { ReplayResult, ScenarioRunnerError, ScenarioRunnerResult } from "./types.ts";

const MAX_TRACE_ENTRIES = 2_048;
const MAX_INSPECTOR_QUEUE = 128;
const MAX_INSPECTOR_RESPONSES = 128;
const MAX_REPLAY_DIFF_LINES = 128;
const UINT64_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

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
  readonly end: (span: ProfilerSpan) => ScenarioRunnerResult<PhaseMeasurement>;
  readonly snapshot: () => PhaseProfile;
}

export function createPhaseProfiler(options: PhaseProfilerOptions = {}): PhaseProfiler {
  const nowMicros = options.nowMicros ?? (() => "0");
  const maxSpans = options.maxSpans ?? 1_024;
  const open = new Map<number, ProfilerSpan>();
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
    if (!isBoundedInteger(maxSpans, 1, MAX_TRACE_ENTRIES) || open.size >= maxSpans) {
      return scenarioFailure(
        "SYTUI_DIAGNOSTIC_INVALID",
        "unavailable",
        [`at most ${maxSpans} active profiler spans`],
        ["profiler span budget exhausted"],
        "close active spans or increase the bounded profiler limit",
        null,
        { operation: "diagnostics.doctor" },
      );
    }
    const started = readMicros(nowMicros);
    if (!started.ok) return started;
    const span = Object.freeze({ id: nextId, phase, startedMicros: started.value });
    nextId += 1;
    open.set(span.id, span);
    return scenarioSuccess(span);
  };

  const end = (span: ProfilerSpan): ScenarioRunnerResult<PhaseMeasurement> => {
    if (!isProfilerSpan(span)) {
      return diagnosticFailure(
        "profiler span is malformed",
        "end the exact span returned by start",
        "diagnostics.doctor",
      );
    }
    const active = open.get(span.id);
    if (
      active === undefined ||
      active.phase !== span.phase ||
      active.startedMicros !== span.startedMicros
    ) {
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
    open.delete(span.id);
    const previous = totals.get(span.phase) ?? { calls: 0, durationMicros: 0n };
    const measurement = Object.freeze({
      phase: span.phase,
      calls: previous.calls + 1,
      durationMicros: (previous.durationMicros + duration - started).toString(),
    });
    totals.set(span.phase, {
      calls: measurement.calls,
      durationMicros: BigInt(measurement.durationMicros),
    });
    return scenarioSuccess(measurement);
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

  return Object.freeze({ start, end, snapshot });
}

export type DoctorSeverity = "info" | "warning";
export type DoctorArea = "route" | "capability" | "unicode" | "scenario";

export interface DoctorFinding {
  readonly area: DoctorArea;
  readonly code: string;
  readonly severity: DoctorSeverity;
  readonly message: string;
  readonly remedy: string;
}

export interface DoctorReport {
  readonly revision: "0.1";
  readonly scenarioHash: string;
  readonly status: "healthy" | "attention";
  readonly claims: readonly string[];
  readonly findings: readonly DoctorFinding[];
  readonly artifactHash: string;
}

export function runDoctor(input: unknown): ScenarioRunnerResult<DoctorReport> {
  const loaded = isLoadedScenario(input) ? scenarioSuccess(input) : loadScenario(input);
  if (!loaded.ok) return loaded;
  const scenario = loaded.value.value;
  const findings: DoctorFinding[] = [];
  for (const hop of scenario.routeEvidence.topology) {
    findings.push({
      area: "route",
      code: "route-evidence-declared",
      severity: "info",
      message: `route evidence includes ${hop.kind}`,
      remedy: "run the matching route/profile cell before claiming physical support",
    });
  }
  for (const evidence of scenario.capabilitySnapshot.evidence) {
    if (evidence.state === "unknown") {
      findings.push({
        area: "capability",
        code: "capability-unknown",
        severity: "warning",
        message: `capability ${evidence.feature} is unknown`,
        remedy: "keep the feature on its conservative fallback until current evidence exists",
      });
    }
    if (evidence.conflict) {
      findings.push({
        area: "capability",
        code: "capability-conflict",
        severity: "warning",
        message: `capability ${evidence.feature} has conflicting evidence`,
        remedy: "resolve the current route evidence before enabling the feature",
      });
    }
  }
  findings.push({
    area: "unicode",
    code: "unicode-profile-declared",
    severity: "info",
    message: "Unicode behavior is identified by the scenario profile hash",
    remedy: "compare CellFrame evidence before changing the Unicode profile",
  });
  if (!scenario.events.some((event) => event.kind === "input")) {
    findings.push({
      area: "scenario",
      code: "scenario-no-input",
      severity: "warning",
      message: "scenario contains no input event",
      remedy: "add keyboard and pointer cases when diagnosing interaction behavior",
    });
  }
  const status: DoctorReport["status"] = findings.some((finding) => finding.severity === "warning")
    ? "attention"
    : "healthy";
  const reportValue: JsonObject = {
    revision: "0.1",
    scenarioHash: loaded.value.scenarioHash,
    status,
    claims: [
      "route and capability results are deterministic declarations",
      "Unicode results identify a profile but do not prove physical terminal behavior",
    ],
    findings: findings.map((finding): JsonObject => ({ ...finding })),
  };
  const report: DoctorReport = Object.freeze({
    revision: "0.1",
    scenarioHash: loaded.value.scenarioHash,
    status,
    claims: Object.freeze([
      "route and capability results are deterministic declarations",
      "Unicode results identify a profile but do not prove physical terminal behavior",
    ]),
    findings: Object.freeze(findings.map((finding) => Object.freeze(finding))),
    artifactHash: hashJson(reportValue),
  });
  return scenarioSuccess(report);
}

export interface TraceViewerRow {
  readonly kind: "record" | "gap";
  readonly sequence: string;
  readonly label: string;
  readonly detail: string;
}

export interface TraceViewerSnapshot {
  readonly selectedIndex: number | null;
  readonly rows: readonly TraceViewerRow[];
  readonly recordCount: number;
  readonly gapCount: number;
}

export interface ReadOnlyTraceViewer {
  readonly snapshot: () => TraceViewerSnapshot;
  readonly select: (index: number | null) => ScenarioRunnerResult<TraceViewerSnapshot>;
  readonly render: () => string;
}

export function createTraceViewer(input: unknown): ScenarioRunnerResult<ReadOnlyTraceViewer> {
  if (!Array.isArray(input) || input.length > MAX_TRACE_ENTRIES) {
    return diagnosticFailure(
      "trace viewer input is not a bounded array",
      `provide at most ${MAX_TRACE_ENTRIES} trace entries`,
      "diagnostics.trace",
    );
  }
  const rows: TraceViewerRow[] = [];
  let recordCount = 0;
  let gapCount = 0;
  let previousSequence = -1n;
  for (const item of input) {
    const record = validateContractValue("TraceRecord", item);
    if (record.ok) {
      if (!isTraceRecord(record.value)) {
        return diagnosticFailure(
          "trace record failed the closed trace contract",
          "provide a complete TraceRecord value",
          "diagnostics.trace",
        );
      }
      const value = record.value;
      const sequence = parseUint64(value.sequence);
      if (sequence === null || sequence <= previousSequence) {
        return diagnosticFailure(
          "trace records are not strictly ordered",
          "provide increasing trace record sequences",
          "diagnostics.trace",
        );
      }
      previousSequence = sequence;
      rows.push(
        Object.freeze({
          kind: "record",
          sequence: value.sequence,
          label: `${value.direction} ${value.phase} ${value.eventKind}`,
          detail: `${value.boundary} ${value.result}${value.errorCode === null ? "" : ` error=${value.errorCode}`}`,
        }),
      );
      recordCount += 1;
      continue;
    }
    const gap = validateContractValue("TraceGap", item);
    if (!gap.ok) {
      return diagnosticFailure(
        "trace viewer entry failed the closed trace contract",
        "provide TraceRecord or TraceGap values from the published contract",
        "diagnostics.trace",
      );
    }
    if (!isTraceGap(gap.value)) {
      return diagnosticFailure(
        "trace gap failed the closed trace contract",
        "provide a complete TraceGap value",
        "diagnostics.trace",
      );
    }
    const value = gap.value;
    const sequence = parseUint64(value.fromSequence);
    if (sequence === null || sequence <= previousSequence) {
      return diagnosticFailure(
        "trace gaps are not strictly ordered",
        "provide increasing trace entry sequences",
        "diagnostics.trace",
      );
    }
    previousSequence = parseUint64(value.toSequence) ?? sequence;
    rows.push(
      Object.freeze({
        kind: "gap",
        sequence: value.fromSequence,
        label: `gap ${value.reason}`,
        detail: `${value.droppedRecords} records ${value.fromSequence}-${value.toSequence}`,
      }),
    );
    gapCount += 1;
  }

  let selectedIndex: number | null = null;
  const snapshot = (): TraceViewerSnapshot =>
    Object.freeze({
      selectedIndex,
      rows: Object.freeze([...rows]),
      recordCount,
      gapCount,
    });
  const select = (index: number | null): ScenarioRunnerResult<TraceViewerSnapshot> => {
    if (index !== null && (!Number.isSafeInteger(index) || index < 0 || index >= rows.length)) {
      return diagnosticFailure(
        "trace viewer selection is outside the bounded row set",
        "select null or an existing trace row",
        "diagnostics.trace",
      );
    }
    selectedIndex = index;
    return scenarioSuccess(snapshot());
  };
  const render = (): string =>
    rows.length === 0
      ? "trace viewer: no records"
      : rows
          .map(
            (row, index) =>
              `${selectedIndex === index ? ">" : " "} ${row.sequence} ${row.label} ${row.detail}`,
          )
          .join("\n");
  return scenarioSuccess(Object.freeze({ snapshot, select, render }));
}

export type InspectorOperation = "snapshot" | "select";

export interface TraceInspectorRequest {
  readonly requestId: string;
  readonly op: InspectorOperation;
  readonly index?: number | null;
}

export type TraceInspectorResponse =
  | Readonly<{
      readonly requestId: string;
      readonly ok: true;
      readonly snapshot: TraceViewerSnapshot;
    }>
  | Readonly<{
      readonly requestId: string;
      readonly ok: false;
      readonly error: ScenarioRunnerError;
    }>;

export interface TraceInspectorOptions {
  readonly maxPendingRequests?: number;
  readonly send?: (response: TraceInspectorResponse) => void;
}

export interface TraceInspectorState {
  readonly disconnected: boolean;
  readonly pendingRequests: number;
  readonly transportFailures: number;
}

export interface ReadOnlyTraceInspector {
  readonly submit: (
    input: unknown,
  ) => ScenarioRunnerResult<Readonly<{ accepted: true; pendingRequests: number }>>;
  readonly pump: (limit?: number) => readonly TraceInspectorResponse[];
  readonly disconnect: () => void;
  readonly state: () => TraceInspectorState;
}

export function createTraceInspector(
  viewer: ReadOnlyTraceViewer,
  options: TraceInspectorOptions = {},
): ReadOnlyTraceInspector {
  const maxPendingRequests = options.maxPendingRequests ?? 32;
  const pending: TraceInspectorRequest[] = [];
  let disconnected = false;
  let transportFailures = 0;

  const submit = (
    input: unknown,
  ): ScenarioRunnerResult<Readonly<{ accepted: true; pendingRequests: number }>> => {
    if (disconnected)
      return inspectorFailure("SYTUI_INSPECTOR_DISCONNECTED", "inspector is disconnected");
    let request: ScenarioRunnerResult<TraceInspectorRequest>;
    try {
      request = parseInspectorRequest(input);
    } catch {
      return inspectorFailure(
        "SYTUI_INSPECTOR_MALFORMED",
        "inspector request could not be read safely",
      );
    }
    if (!request.ok) return request;
    if (!isBoundedInteger(maxPendingRequests, 1, MAX_INSPECTOR_QUEUE)) {
      return inspectorFailure("SYTUI_INSPECTOR_BACKPRESSURE", "inspector queue limit is invalid");
    }
    if (pending.length >= maxPendingRequests) {
      return inspectorFailure(
        "SYTUI_INSPECTOR_BACKPRESSURE",
        "inspector request queue is full; render and host work remain independent",
      );
    }
    pending.push(request.value);
    return scenarioSuccess(Object.freeze({ accepted: true, pendingRequests: pending.length }));
  };

  const pump = (limit = MAX_INSPECTOR_RESPONSES): readonly TraceInspectorResponse[] => {
    if (disconnected) return Object.freeze([]);
    const responses: TraceInspectorResponse[] = [];
    const boundedLimit = Math.min(Math.max(1, limit), MAX_INSPECTOR_RESPONSES);
    while (pending.length > 0 && responses.length < boundedLimit) {
      const request = pending.shift();
      if (request === undefined) break;
      const response = makeInspectorResponse(viewer, request);
      responses.push(response);
      if (options.send !== undefined) {
        try {
          options.send(response);
        } catch {
          transportFailures += 1;
          disconnected = true;
          pending.length = 0;
          break;
        }
      }
    }
    return Object.freeze(responses);
  };

  const disconnect = (): void => {
    disconnected = true;
    pending.length = 0;
  };

  const state = (): TraceInspectorState =>
    Object.freeze({ disconnected, pendingRequests: pending.length, transportFailures });

  return Object.freeze({ submit, pump, disconnect, state });
}

export function serializeReplayArtifact(result: ReplayResult): string {
  const artifact: JsonObject = {
    schema: "sytui.replay-artifact:0.1",
    scenarioHash: result.scenarioHash,
    outcome: result.outcome,
    outcomeMatches: result.outcomeMatches,
    hashes: {
      semanticHash: result.hashes.semanticHash,
      cellFrameHash: result.hashes.cellFrameHash,
      transactionHash: result.hashes.transactionHash,
      traceHash: result.hashes.traceHash,
    },
    events: result.events.map(
      (event): JsonObject => ({
        sequence: event.sequence,
        virtualTimeMicros: event.virtualTimeMicros,
        kind: event.kind,
        status: event.status,
        randomSample: event.randomSample,
      }),
    ),
    evidence: result.evidence.map((evidence) => ({
      class: evidence.class,
      hash: evidence.hash,
      status: evidence.status,
    })),
  };
  return serializeCanonicalJson(artifact);
}

export function formatReplayDiff(expected: ReplayResult, received: ReplayResult): string {
  const differences: string[] = [];
  appendReplayDifference(differences, "scenarioHash", expected.scenarioHash, received.scenarioHash);
  appendReplayDifference(differences, "outcome", expected.outcome, received.outcome);
  appendReplayDifference(
    differences,
    "outcomeMatches",
    String(expected.outcomeMatches),
    String(received.outcomeMatches),
  );
  const hashKeys = ["semanticHash", "cellFrameHash", "transactionHash", "traceHash"] as const;
  for (const key of hashKeys) {
    appendReplayDifference(
      differences,
      `hashes.${key}`,
      expected.hashes[key] ?? "null",
      received.hashes[key] ?? "null",
    );
  }
  if (expected.events.length !== received.events.length) {
    differences.push(
      `events.length: expected ${expected.events.length}; received ${received.events.length}`,
    );
  }
  for (
    let index = 0;
    index < Math.min(expected.events.length, received.events.length);
    index += 1
  ) {
    const expectedEvent = expected.events[index];
    const receivedEvent = received.events[index];
    appendReplayDifference(
      differences,
      `events[${index}].kind`,
      expectedEvent?.kind ?? "missing",
      receivedEvent?.kind ?? "missing",
    );
    appendReplayDifference(
      differences,
      `events[${index}].status`,
      expectedEvent?.status ?? "missing",
      receivedEvent?.status ?? "missing",
    );
    if (differences.length >= MAX_REPLAY_DIFF_LINES) break;
  }
  if (expected.evidence.length !== received.evidence.length) {
    differences.push(
      `evidence.length: expected ${expected.evidence.length}; received ${received.evidence.length}`,
    );
  }
  for (
    let index = 0;
    index < Math.min(expected.evidence.length, received.evidence.length);
    index += 1
  ) {
    const expectedEvidence = expected.evidence[index];
    const receivedEvidence = received.evidence[index];
    appendReplayDifference(
      differences,
      `evidence[${index}].class`,
      expectedEvidence?.class ?? "missing",
      receivedEvidence?.class ?? "missing",
    );
    appendReplayDifference(
      differences,
      `evidence[${index}].status`,
      expectedEvidence?.status ?? "missing",
      receivedEvidence?.status ?? "missing",
    );
    appendReplayDifference(
      differences,
      `evidence[${index}].hash`,
      expectedEvidence?.hash ?? "null",
      receivedEvidence?.hash ?? "null",
    );
    if (differences.length >= MAX_REPLAY_DIFF_LINES) break;
  }
  if (differences.length === 0) return "no replay differences";
  return differences.join("\n");
}

function appendReplayDifference(
  differences: string[],
  label: string,
  expected: string,
  received: string,
): void {
  if (expected !== received)
    differences.push(`${label}: expected ${expected}; received ${received}`);
}

function parseInspectorRequest(input: unknown): ScenarioRunnerResult<TraceInspectorRequest> {
  if (
    !isRecord(input) ||
    typeof input.requestId !== "string" ||
    !IDENTIFIER_PATTERN.test(input.requestId)
  ) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector request requires a bounded requestId",
    );
  }
  if (input.op !== "snapshot" && input.op !== "select") {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector request has an unknown operation",
    );
  }
  const rawIndex = input.index;
  const index: number | null | undefined =
    rawIndex === undefined || rawIndex === null
      ? rawIndex
      : typeof rawIndex === "number"
        ? rawIndex
        : undefined;
  if (
    rawIndex !== undefined &&
    rawIndex !== null &&
    (typeof rawIndex !== "number" ||
      !Number.isSafeInteger(rawIndex) ||
      rawIndex < 0 ||
      rawIndex >= MAX_TRACE_ENTRIES)
  ) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector selection is outside the bounded range",
    );
  }
  if (input.op === "select" && index === undefined) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "select requests require an index or null",
    );
  }
  return scenarioSuccess(
    Object.freeze({
      requestId: input.requestId,
      op: input.op,
      ...(index === undefined ? {} : { index }),
    }),
  );
}

function makeInspectorResponse(
  viewer: ReadOnlyTraceViewer,
  request: TraceInspectorRequest,
): TraceInspectorResponse {
  try {
    const result =
      request.op === "snapshot"
        ? scenarioSuccess(viewer.snapshot())
        : viewer.select(request.index ?? null);
    return result.ok
      ? Object.freeze({ requestId: request.requestId, ok: true, snapshot: result.value })
      : Object.freeze({ requestId: request.requestId, ok: false, error: result.error });
  } catch (cause: unknown) {
    const failure = scenarioFailure(
      "SYTUI_INSPECTOR_FAILURE",
      "unavailable",
      ["a read-only trace viewer that returns a snapshot"],
      ["trace viewer failed during inspection"],
      "keep the render and host path active and recreate the inspector",
      null,
      { operation: "diagnostics.inspect", cause: redactedCauseMetadata(cause) },
    );
    if (failure.ok) {
      throw new Error("inspector failure unexpectedly succeeded", { cause });
    }
    return Object.freeze({ requestId: request.requestId, ok: false, error: failure.error });
  }
}

function inspectorFailure(
  code:
    | "SYTUI_INSPECTOR_MALFORMED"
    | "SYTUI_INSPECTOR_BACKPRESSURE"
    | "SYTUI_INSPECTOR_DISCONNECTED",
  received: string,
): ScenarioRunnerResult<never> {
  return scenarioFailure(
    code,
    code === "SYTUI_INSPECTOR_BACKPRESSURE" ? "unavailable" : "invalid-input",
    ["a bounded read-only inspector request"],
    [received],
    "repair or disconnect the inspector without changing the host session",
    null,
    { operation: "diagnostics.inspect" },
  );
}

function diagnosticFailure(
  received: string,
  remedy: string,
  operation: "diagnostics.doctor" | "diagnostics.trace",
): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_DIAGNOSTIC_INVALID",
    "invalid-input",
    ["a bounded deterministic diagnostic input"],
    [received],
    remedy,
    null,
    { operation },
  );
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
      { operation: "diagnostics.doctor", cause: redactedCauseMetadata(cause) },
    );
  }
}

function parseUint64(value: string): bigint | null {
  if (!UINT64_PATTERN.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function isBoundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isProfilerSpan(value: unknown): value is ProfilerSpan {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.id) &&
    typeof value.phase === "string" &&
    typeof value.startedMicros === "string"
  );
}

function isTraceRecord(value: unknown): value is TraceRecord {
  return (
    isRecord(value) &&
    typeof value.sequence === "string" &&
    typeof value.direction === "string" &&
    typeof value.phase === "string" &&
    typeof value.eventKind === "string" &&
    typeof value.boundary === "string" &&
    typeof value.result === "string"
  );
}

function isTraceGap(value: unknown): value is TraceGap {
  return (
    isRecord(value) &&
    typeof value.fromSequence === "string" &&
    typeof value.toSequence === "string" &&
    typeof value.droppedRecords === "number" &&
    typeof value.reason === "string"
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
