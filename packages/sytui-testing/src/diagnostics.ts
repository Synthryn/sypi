import {
  normalizeJsonValue,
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
import { redactText } from "./privacy.ts";
import { isLoadedScenario, loadScenario } from "./scenario.ts";
import {
  EVIDENCE_CLASSES,
  type ReplayResult,
  type ScenarioRunnerError,
  type ScenarioRunnerResult,
} from "./types.ts";

const MAX_TRACE_ENTRIES = 2_048;
const MAX_INSPECTOR_QUEUE = 128;
const MAX_INSPECTOR_RESPONSES = 128;
const MAX_REPLAY_DIFF_LINES = 128;
const UINT64_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;
const UINT64_MAX = (1n << 64n) - 1n;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const SNAPSHOT_KEYS = Object.freeze(["selectedIndex", "rows", "recordCount", "gapCount"]);
const TRACE_VIEWER_ROW_KEYS = Object.freeze(["kind", "sequence", "label", "detail"]);
const PROFILER_OPTION_KEYS = Object.freeze(["nowMicros", "maxSpans"]);
const INSPECTOR_REQUEST_KEYS = Object.freeze(["requestId", "op", "index"]);
const REPLAY_RESULT_KEYS = Object.freeze([
  "scenarioHash",
  "outcome",
  "expectedOutcome",
  "outcomeMatches",
  "hashes",
  "artifactHash",
  "evidence",
  "events",
  "finalVirtualTimeMicros",
  "finalRouteGeneration",
  "finalViewport",
  "closeReason",
]);
const REPLAY_HASH_KEYS = Object.freeze([
  "semanticHash",
  "cellFrameHash",
  "transactionHash",
  "traceHash",
]);
const REPLAY_EVENT_KEYS = Object.freeze([
  "sequence",
  "virtualTimeMicros",
  "kind",
  "status",
  "randomSample",
]);
const REPLAY_EVIDENCE_KEYS = Object.freeze(["class", "status", "hash", "payload"]);
const REPLAY_VIEWPORT_KEYS = Object.freeze(["columns", "rows"]);
const LIBRARY_TRACE_VIEWERS = new WeakSet();
const SAFE_REPLAY_DIFF_TEXT = new Set<string>([
  "accepted",
  "accessibility",
  "adapter",
  "cancelled",
  "cell-frame",
  "close",
  "closed",
  "completed",
  "desynchronized",
  "emitted",
  "encoder-session",
  "external-result",
  "failed",
  "failure",
  "fault",
  "input",
  "input-parser-pty",
  "normal",
  "output-capacity",
  "pixel-physical",
  "resize",
  "route-multiplexer",
  "security",
  "semantic",
  "unavailable",
  "unsupported",
]);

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
  try {
    return createTraceViewerInternal(input);
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_DIAGNOSTIC_INVALID",
      "invalid-input",
      ["plain bounded trace entries"],
      ["trace viewer input could not be read safely"],
      "provide plain TraceRecord or TraceGap values without accessors or proxy traps",
      null,
      diagnosticContext("diagnostics.trace", cause),
    );
  }
}

function createTraceViewerInternal(input: unknown): ScenarioRunnerResult<ReadOnlyTraceViewer> {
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
  const viewer = Object.freeze({ snapshot, select, render });
  LIBRARY_TRACE_VIEWERS.add(viewer);
  return scenarioSuccess(viewer);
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
  readonly send?: (response: TraceInspectorResponse) => void | PromiseLike<void>;
}

export interface TraceInspectorState {
  readonly disconnected: boolean;
  readonly pendingRequests: number;
  readonly inFlightSends: number;
  readonly terminatedRequests: number;
  readonly transportFailures: number;
}

interface InFlightInspectorSend {
  readonly request: TraceInspectorRequest;
  settled: boolean;
  terminalized: boolean;
}

export interface ReadOnlyTraceInspector {
  readonly submit: (
    input: unknown,
  ) => ScenarioRunnerResult<Readonly<{ accepted: true; pendingRequests: number }>>;
  readonly pump: (limit?: unknown) => ScenarioRunnerResult<readonly TraceInspectorResponse[]>;
  readonly disconnect: () => void;
  readonly state: () => TraceInspectorState;
}

export function createTraceInspector(
  viewer: unknown,
  options: TraceInspectorOptions = {},
): ReadOnlyTraceInspector {
  let maxPendingRequests: unknown;
  let send: TraceInspectorOptions["send"];
  try {
    maxPendingRequests = options.maxPendingRequests ?? 32;
    send = options.send;
  } catch {
    maxPendingRequests = 0;
    send = undefined;
  }
  const pending: TraceInspectorRequest[] = [];
  const terminated: TraceInspectorResponse[] = [];
  const inFlight = new Map<number, InFlightInspectorSend>();
  let disconnected = false;
  let nextInFlightId = 1;
  let terminatedRequests = 0;
  let transportFailures = 0;
  const trustedViewer = isLibraryTraceViewer(viewer) ? viewer : null;

  const terminatePendingRequests = (): void => {
    while (pending.length > 0) {
      const request = pending.shift();
      if (request === undefined) break;
      terminated.push(makeInspectorFailureResponse(request, "inspector disconnected"));
      terminatedRequests += 1;
    }
  };

  const terminateInFlightSends = (): void => {
    for (const inFlightSend of inFlight.values()) {
      if (inFlightSend.terminalized) continue;
      inFlightSend.terminalized = true;
      terminated.push(
        makeInspectorFailureResponse(inFlightSend.request, "inspector disconnected during send"),
      );
      terminatedRequests += 1;
    }
  };

  const disconnectTransport = (): void => {
    if (disconnected) return;
    disconnected = true;
    terminatePendingRequests();
    terminateInFlightSends();
  };

  const recordTransportFailure = (): void => {
    transportFailures += 1;
    disconnectTransport();
  };

  const sendResponse = (
    request: TraceInspectorRequest,
    response: TraceInspectorResponse,
  ): TraceInspectorResponse => {
    if (send === undefined || disconnected) return response;
    try {
      const completion = send(response);
      if (!isPromiseLike(completion)) return response;
      const sendId = nextInFlightId;
      nextInFlightId += 1;
      inFlight.set(sendId, { request, settled: false, terminalized: false });
      void Promise.resolve(completion).then(
        () => {
          settleInFlightSend(inFlight, sendId, false, recordTransportFailure);
          return undefined;
        },
        () => {
          settleInFlightSend(inFlight, sendId, true, recordTransportFailure);
          return undefined;
        },
      );
      return response;
    } catch {
      recordTransportFailure();
      return makeInspectorFailureResponse(request, "inspector transport failed during send");
    }
  };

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
    if (
      typeof maxPendingRequests !== "number" ||
      !isBoundedInteger(maxPendingRequests, 1, MAX_INSPECTOR_QUEUE)
    ) {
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

  const pump = (
    limit: unknown = MAX_INSPECTOR_RESPONSES,
  ): ScenarioRunnerResult<readonly TraceInspectorResponse[]> => {
    const normalizedLimit = normalizeInspectorPumpLimit(limit);
    if (!normalizedLimit.ok) return normalizedLimit;
    const responses: TraceInspectorResponse[] = [];
    const boundedLimit = normalizedLimit.value;
    while (terminated.length > 0 && responses.length < boundedLimit) {
      const response = terminated.shift();
      if (response === undefined) break;
      responses.push(response);
    }
    if (disconnected || inFlight.size > 0) return scenarioSuccess(Object.freeze(responses));
    while (pending.length > 0 && responses.length < boundedLimit) {
      const request = pending.shift();
      if (request === undefined) break;
      const response = makeInspectorResponse(trustedViewer, request);
      responses.push(sendResponse(request, response));
      if (disconnected || inFlight.size > 0) break;
    }
    return scenarioSuccess(Object.freeze(responses));
  };

  const disconnect = (): void => {
    disconnectTransport();
  };

  const state = (): TraceInspectorState =>
    Object.freeze({
      disconnected,
      pendingRequests: pending.length,
      inFlightSends: inFlight.size,
      terminatedRequests,
      transportFailures,
    });

  return Object.freeze({ submit, pump, disconnect, state });
}

export function serializeReplayArtifact(result: unknown): ScenarioRunnerResult<string> {
  try {
    const normalized = normalizeJsonValue(result);
    if (!normalized.ok || !isJsonObject(normalized.value)) return replayArtifactFailure();
    const artifact = replayArtifactValue(normalized.value);
    if (artifact === null) return replayArtifactFailure();
    return scenarioSuccess(serializeCanonicalJson(artifact));
  } catch (cause: unknown) {
    return replayArtifactFailure(cause);
  }
}

function replayArtifactValue(result: JsonObject): JsonObject | null {
  if (!hasExactKeys(result, REPLAY_RESULT_KEYS)) return null;
  const scenarioHash = result.scenarioHash;
  const outcome = result.outcome;
  const expectedOutcome = result.expectedOutcome;
  const outcomeMatches = result.outcomeMatches;
  const artifactHash = result.artifactHash;
  const hashes = result.hashes;
  const events = result.events;
  const evidence = result.evidence;
  const finalVirtualTimeMicros = result.finalVirtualTimeMicros;
  const finalRouteGeneration = result.finalRouteGeneration;
  const finalViewport = result.finalViewport;
  const closeReason = result.closeReason;
  if (
    !isSha256(scenarioHash) ||
    !isReplayOutcome(outcome) ||
    !isReplayOutcome(expectedOutcome) ||
    typeof outcomeMatches !== "boolean" ||
    !isSha256(artifactHash) ||
    !isReplayHashes(hashes) ||
    !Array.isArray(events) ||
    events.length > MAX_TRACE_ENTRIES ||
    !Array.isArray(evidence) ||
    !isUint64Text(finalVirtualTimeMicros) ||
    !isUint64Text(finalRouteGeneration) ||
    !isReplayViewport(finalViewport) ||
    !isCloseReason(closeReason) ||
    outcomeMatches !== (outcome === expectedOutcome)
  ) {
    return null;
  }
  const replayEvents = normalizeReplayArtifactEvents(events);
  const replayEvidence = normalizeReplayArtifactEvidence(evidence);
  if (
    replayEvents === null ||
    replayEvidence === null ||
    !hasReplayEventInvariants(replayEvents, finalVirtualTimeMicros, closeReason, outcome) ||
    !hasCompleteReplayEvidence(replayEvidence) ||
    !hasProjectedReplayHashes(hashes, replayEvidence)
  ) {
    return null;
  }
  const projectedEvidence = projectReplayEvidence(replayEvidence);
  if (artifactHash !== hashJson(projectedEvidence)) return null;
  return {
    schema: "sytui.replay-artifact:0.1",
    scenarioHash,
    outcome,
    expectedOutcome,
    outcomeMatches,
    artifactHash,
    hashes: {
      semanticHash: hashes.semanticHash,
      cellFrameHash: hashes.cellFrameHash,
      transactionHash: hashes.transactionHash,
      traceHash: hashes.traceHash,
    },
    events: replayEvents.map(
      (event): JsonObject => ({
        sequence: event.sequence,
        virtualTimeMicros: event.virtualTimeMicros,
        kind: event.kind,
        status: event.status,
        randomSample: event.randomSample,
      }),
    ),
    evidence: projectedEvidence.map((artifact) => ({
      class: artifact.class,
      hash: artifact.hash,
      status: artifact.status,
    })),
    finalVirtualTimeMicros,
    finalRouteGeneration,
    finalViewport: {
      columns: finalViewport.columns,
      rows: finalViewport.rows,
    },
    closeReason,
  };
}

function replayArtifactFailure(cause?: unknown): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_SCENARIO_INVALID",
    "invalid-input",
    ["a complete bounded ReplayResult"],
    ["replay artifact input is malformed or unreadable"],
    "serialize only an immutable ReplayResult returned by replayScenario",
    null,
    {
      operation: "scenario.diff",
      cause: cause === undefined ? null : redactedCauseMetadata(cause),
    },
  );
}

interface ReplayArtifactHashes extends JsonObject {
  readonly semanticHash: string | null;
  readonly cellFrameHash: string | null;
  readonly transactionHash: string | null;
  readonly traceHash: string | null;
}

interface ReplayArtifactEvent extends JsonObject {
  readonly sequence: string;
  readonly virtualTimeMicros: string;
  readonly kind: string;
  readonly status: string;
  readonly randomSample: string;
}

interface ReplayArtifactEvidence extends JsonObject {
  readonly class: string;
  readonly status: string;
  readonly hash: string | null;
  readonly payload: JsonValue;
}

interface ReplayArtifactViewport extends JsonObject {
  readonly columns: number;
  readonly rows: number;
}

function isReplayHashes(value: JsonValue): value is ReplayArtifactHashes {
  return (
    isJsonObject(value) &&
    hasExactKeys(value, REPLAY_HASH_KEYS) &&
    isSha256OrNull(value.semanticHash) &&
    isSha256OrNull(value.cellFrameHash) &&
    isSha256OrNull(value.transactionHash) &&
    isSha256OrNull(value.traceHash)
  );
}

function isReplayArtifactEvent(value: JsonValue): value is ReplayArtifactEvent {
  return (
    isJsonObject(value) &&
    hasExactKeys(value, REPLAY_EVENT_KEYS) &&
    isUint64Text(value.sequence) &&
    isUint64Text(value.virtualTimeMicros) &&
    typeof value.kind === "string" &&
    SAFE_REPLAY_DIFF_TEXT.has(value.kind) &&
    (value.kind === "close" ||
      value.kind === "external-result" ||
      value.kind === "fault" ||
      value.kind === "input" ||
      value.kind === "output-capacity" ||
      value.kind === "resize") &&
    typeof value.status === "string" &&
    (value.status === "accepted" ||
      value.status === "cancelled" ||
      value.status === "failed" ||
      value.status === "unavailable") &&
    isUint64Text(value.randomSample)
  );
}

function isReplayArtifactEvidence(value: JsonValue): value is ReplayArtifactEvidence {
  return (
    isJsonObject(value) &&
    hasExactKeys(value, REPLAY_EVIDENCE_KEYS) &&
    typeof value.class === "string" &&
    EVIDENCE_CLASSES.some((candidate) => candidate === value.class) &&
    typeof value.status === "string" &&
    (value.status === "emitted" ||
      value.status === "unavailable" ||
      value.status === "unsupported") &&
    isSha256OrNull(value.hash) &&
    Object.hasOwn(value, "payload")
  );
}

function isReplayViewport(value: JsonValue): value is ReplayArtifactViewport {
  return (
    isJsonObject(value) &&
    hasExactKeys(value, REPLAY_VIEWPORT_KEYS) &&
    typeof value.columns === "number" &&
    typeof value.rows === "number" &&
    isBoundedInteger(value.columns, 0, 1_000_000) &&
    isBoundedInteger(value.rows, 0, 1_000_000)
  );
}

function isReplayOutcome(value: JsonValue): value is string {
  return (
    value === "closed" ||
    value === "completed" ||
    value === "desynchronized" ||
    value === "failed" ||
    value === "unavailable"
  );
}

function isCloseReason(value: JsonValue): value is "cancelled" | "failure" | "normal" | null {
  return value === "cancelled" || value === "failure" || value === "normal" || value === null;
}

function isSha256OrNull(value: JsonValue): value is string | null {
  return value === null || isSha256(value);
}

function isSha256(value: JsonValue): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function isUint64Text(value: JsonValue): value is string {
  return typeof value === "string" && parseUint64(value) !== null;
}

function normalizeReplayArtifactEvents(
  events: readonly JsonValue[],
): readonly ReplayArtifactEvent[] | null {
  const normalized: ReplayArtifactEvent[] = [];
  for (const event of events) {
    if (!isReplayArtifactEvent(event)) return null;
    normalized.push(event);
  }
  return Object.freeze(normalized);
}

function normalizeReplayArtifactEvidence(
  evidence: readonly JsonValue[],
): readonly ReplayArtifactEvidence[] | null {
  const normalized: ReplayArtifactEvidence[] = [];
  for (const artifact of evidence) {
    if (!isReplayArtifactEvidence(artifact)) return null;
    normalized.push(artifact);
  }
  return Object.freeze(normalized);
}

function hasReplayEventInvariants(
  events: readonly ReplayArtifactEvent[],
  finalVirtualTimeMicros: string,
  closeReason: "cancelled" | "failure" | "normal" | null,
  outcome: string,
): boolean {
  if (events.length === 0) {
    return finalVirtualTimeMicros === "0" && closeReason === null && outcome === "completed";
  }
  let previousSequence = -1n;
  let previousVirtualTime = 0n;
  let closeIndex = -1;
  let sawUnavailable = false;
  let sawFailure = closeReason === "cancelled" || closeReason === "failure";
  let sawFault = false;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event === undefined) return false;
    const sequence = parseUint64(event.sequence);
    const virtualTime = parseUint64(event.virtualTimeMicros);
    if (
      sequence === null ||
      virtualTime === null ||
      sequence <= previousSequence ||
      virtualTime < previousVirtualTime
    ) {
      return false;
    }
    previousSequence = sequence;
    previousVirtualTime = virtualTime;
    if (event.kind === "close") {
      if (index !== events.length - 1) return false;
      closeIndex = index;
    }
    if (event.kind === "fault") sawFault = true;
    if (event.status === "unavailable") sawUnavailable = true;
    if (event.status === "cancelled" || event.status === "failed") sawFailure = true;
  }
  const lastEvent = events.at(-1);
  if (lastEvent === undefined || lastEvent.virtualTimeMicros !== finalVirtualTimeMicros)
    return false;
  if ((closeIndex === -1) !== (closeReason === null)) return false;
  if (sawUnavailable) return outcome === "unavailable";
  if (sawFault) return outcome === "desynchronized" || outcome === "failed";
  if (sawFailure) return outcome === "failed";
  return closeReason === "normal" ? outcome === "closed" : outcome === "completed";
}

function hasCompleteReplayEvidence(evidence: readonly ReplayArtifactEvidence[]): boolean {
  if (evidence.length !== EVIDENCE_CLASSES.length) return false;
  for (let index = 0; index < EVIDENCE_CLASSES.length; index += 1) {
    const expectedClass = EVIDENCE_CLASSES[index];
    const artifact = evidence[index];
    if (expectedClass === undefined || artifact === undefined || artifact.class !== expectedClass) {
      return false;
    }
    if (artifact.status === "emitted") {
      if (
        artifact.hash === null ||
        !isReplayEvidencePayload(artifact.payload, artifact.class) ||
        artifact.hash !== hashJson(artifact.payload)
      ) {
        return false;
      }
      continue;
    }
    if (artifact.hash !== null || artifact.payload !== null) return false;
  }
  return true;
}

function isReplayEvidencePayload(value: JsonValue, evidenceClass: string): boolean {
  return (
    isJsonObject(value) &&
    hasExactKeys(value, ["authority", "class", "observations"]) &&
    value.class === evidenceClass &&
    typeof value.authority === "string" &&
    isJsonArray(value.observations) &&
    value.observations.length > 0 &&
    value.observations.length <= MAX_TRACE_ENTRIES
  );
}

function hasProjectedReplayHashes(
  hashes: ReplayArtifactHashes,
  evidence: readonly ReplayArtifactEvidence[],
): boolean {
  return (
    hashes.semanticHash === findReplayEvidenceHash(evidence, "semantic") &&
    hashes.cellFrameHash === findReplayEvidenceHash(evidence, "cell-frame") &&
    hashes.transactionHash === findReplayEvidenceHash(evidence, "encoder-session") &&
    hashes.traceHash === findReplayEvidenceHash(evidence, "input-parser-pty")
  );
}

function findReplayEvidenceHash(
  evidence: readonly ReplayArtifactEvidence[],
  evidenceClass: string,
): string | null {
  for (const artifact of evidence) {
    if (artifact.class === evidenceClass) return artifact.hash;
  }
  return null;
}

function projectReplayEvidence(evidence: readonly ReplayArtifactEvidence[]): JsonObject[] {
  return evidence.map(
    (artifact): JsonObject => ({
      class: artifact.class,
      hash: artifact.hash,
      status: artifact.status,
    }),
  );
}

export function formatReplayDiff(expected: ReplayResult, received: ReplayResult): string {
  try {
    const normalizedExpected = normalizeReplayDiffInput(expected);
    const normalizedReceived = normalizeReplayDiffInput(received);
    if (normalizedExpected === null || normalizedReceived === null)
      return "replay diff unavailable";
    return formatNormalizedReplayDiff(normalizedExpected, normalizedReceived);
  } catch {
    return "replay diff unavailable";
  }
}

function normalizeReplayDiffInput(input: unknown): JsonObject | null {
  const normalized = normalizeJsonValue(input);
  return normalized.ok && isJsonObject(normalized.value) ? normalized.value : null;
}

function formatNormalizedReplayDiff(expected: JsonObject, received: JsonObject): string {
  const differences: string[] = [];
  appendReplayDifference(differences, "scenarioHash", expected.scenarioHash, received.scenarioHash);
  appendReplayDifference(differences, "outcome", expected.outcome, received.outcome);
  appendReplayDifference(
    differences,
    "expectedOutcome",
    expected.expectedOutcome,
    received.expectedOutcome,
  );
  appendReplayDifference(
    differences,
    "outcomeMatches",
    expected.outcomeMatches,
    received.outcomeMatches,
  );
  appendReplayDifference(differences, "artifactHash", expected.artifactHash, received.artifactHash);
  appendReplayHashDifferences(differences, expected.hashes, received.hashes);
  appendReplayEventDifferences(differences, expected.events, received.events);
  appendReplayEvidenceDifferences(differences, expected.evidence, received.evidence);
  appendReplayDifference(
    differences,
    "finalVirtualTimeMicros",
    expected.finalVirtualTimeMicros,
    received.finalVirtualTimeMicros,
  );
  appendReplayDifference(
    differences,
    "finalRouteGeneration",
    expected.finalRouteGeneration,
    received.finalRouteGeneration,
  );
  appendReplayViewportDifferences(differences, expected.finalViewport, received.finalViewport);
  appendReplayDifference(differences, "closeReason", expected.closeReason, received.closeReason);
  if (differences.length === 0) return "no replay differences";
  if (differences.length >= MAX_REPLAY_DIFF_LINES) {
    differences[MAX_REPLAY_DIFF_LINES - 1] =
      `replay differences truncated at ${MAX_REPLAY_DIFF_LINES} lines`;
  }
  return differences.join("\n");
}

function appendReplayHashDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  const expectedHashes = isJsonObject(expected) ? expected : null;
  const receivedHashes = isJsonObject(received) ? received : null;
  if (expectedHashes === null || receivedHashes === null) {
    appendReplayDifference(differences, "hashes", expected, received);
    return;
  }
  const hashKeys = ["semanticHash", "cellFrameHash", "transactionHash", "traceHash"] as const;
  for (const key of hashKeys) {
    appendReplayDifference(differences, `hashes.${key}`, expectedHashes[key], receivedHashes[key]);
  }
}

function appendReplayEventDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  if (!isJsonArray(expected) || !isJsonArray(received)) {
    appendReplayDifference(differences, "events", expected, received);
    return;
  }
  appendReplayDifference(differences, "events.length", expected.length, received.length);
  const length = Math.min(expected.length, received.length);
  for (let index = 0; index < length && differences.length < MAX_REPLAY_DIFF_LINES; index += 1) {
    const expectedValue = expected[index];
    const receivedValue = received[index];
    const expectedEvent = isJsonObject(expectedValue) ? expectedValue : null;
    const receivedEvent = isJsonObject(receivedValue) ? receivedValue : null;
    if (expectedEvent === null || receivedEvent === null) {
      appendReplayDifference(differences, `events[${index}]`, expectedValue, receivedValue);
      continue;
    }
    for (const key of [
      "sequence",
      "virtualTimeMicros",
      "kind",
      "status",
      "randomSample",
    ] as const) {
      appendReplayDifference(
        differences,
        `events[${index}].${key}`,
        expectedEvent[key],
        receivedEvent[key],
      );
    }
  }
}

function appendReplayEvidenceDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  if (!isJsonArray(expected) || !isJsonArray(received)) {
    appendReplayDifference(differences, "evidence", expected, received);
    return;
  }
  appendReplayDifference(differences, "evidence.length", expected.length, received.length);
  const length = Math.min(expected.length, received.length);
  for (let index = 0; index < length && differences.length < MAX_REPLAY_DIFF_LINES; index += 1) {
    const expectedValue = expected[index];
    const receivedValue = received[index];
    const expectedEvidence = isJsonObject(expectedValue) ? expectedValue : null;
    const receivedEvidence = isJsonObject(receivedValue) ? receivedValue : null;
    if (expectedEvidence === null || receivedEvidence === null) {
      appendReplayDifference(differences, `evidence[${index}]`, expectedValue, receivedValue);
      continue;
    }
    appendReplayDifference(
      differences,
      `evidence[${index}].class`,
      expectedEvidence.class,
      receivedEvidence.class,
    );
    appendReplayDifference(
      differences,
      `evidence[${index}].status`,
      expectedEvidence.status,
      receivedEvidence.status,
    );
    appendReplayDifference(
      differences,
      `evidence[${index}].hash`,
      expectedEvidence.hash,
      receivedEvidence.hash,
    );
    if (
      isPayloadDiffEvidenceClass(expectedEvidence.class) &&
      expectedEvidence.class === receivedEvidence.class
    ) {
      appendReplayPayloadDifferences(
        differences,
        `evidence[${index}].payload`,
        Object.hasOwn(expectedEvidence, "payload"),
        expectedEvidence.payload ?? null,
        Object.hasOwn(receivedEvidence, "payload"),
        receivedEvidence.payload ?? null,
      );
    }
  }
}

function appendReplayViewportDifferences(
  differences: string[],
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  const expectedViewport = isJsonObject(expected) ? expected : null;
  const receivedViewport = isJsonObject(received) ? received : null;
  if (expectedViewport === null || receivedViewport === null) {
    appendReplayDifference(differences, "finalViewport", expected, received);
    return;
  }
  appendReplayDifference(
    differences,
    "finalViewport.columns",
    expectedViewport.columns,
    receivedViewport.columns,
  );
  appendReplayDifference(
    differences,
    "finalViewport.rows",
    expectedViewport.rows,
    receivedViewport.rows,
  );
}

function appendReplayDifference(
  differences: string[],
  label: string,
  expected: unknown,
  received: unknown,
): void {
  if (differences.length >= MAX_REPLAY_DIFF_LINES || expected === received) return;
  differences.push(
    `${label}: expected ${summarizeReplayDifferenceValue(expected)}; received ${summarizeReplayDifferenceValue(received)}`,
  );
}

function appendReplayPayloadDifferences(
  differences: string[],
  path: string,
  expectedPresent: boolean,
  expected: JsonValue,
  receivedPresent: boolean,
  received: JsonValue,
): void {
  if (differences.length >= MAX_REPLAY_DIFF_LINES) return;
  if (!expectedPresent || !receivedPresent) {
    appendReplayPayloadDifference(
      differences,
      path,
      expectedPresent ? expected : undefined,
      receivedPresent ? received : undefined,
    );
    return;
  }
  if (expected === received) return;
  if (expected === null || received === null) {
    appendReplayPayloadDifference(differences, path, expected, received);
    return;
  }
  if (isJsonArray(expected) && isJsonArray(received)) {
    const length = Math.max(expected.length, received.length);
    for (let index = 0; index < length; index += 1) {
      appendReplayPayloadDifferences(
        differences,
        `${path}[${index}]`,
        Object.hasOwn(expected, index),
        expected[index] ?? null,
        Object.hasOwn(received, index),
        received[index] ?? null,
      );
      if (differences.length >= MAX_REPLAY_DIFF_LINES) return;
    }
    return;
  }
  if (isJsonObject(expected) && isJsonObject(received)) {
    const keys = Object.keys(expected).concat(Object.keys(received));
    sortStrings(keys);
    let previous: string | null = null;
    let fieldIndex = 0;
    for (const key of keys) {
      if (key === previous) continue;
      previous = key;
      fieldIndex += 1;
      appendReplayPayloadDifferences(
        differences,
        `${path}.field-${fieldIndex}`,
        Object.hasOwn(expected, key),
        expected[key] ?? null,
        Object.hasOwn(received, key),
        received[key] ?? null,
      );
      if (differences.length >= MAX_REPLAY_DIFF_LINES) return;
    }
    return;
  }
  appendReplayPayloadDifference(differences, path, expected, received);
}

function appendReplayPayloadDifference(
  differences: string[],
  path: string,
  expected: JsonValue | undefined,
  received: JsonValue | undefined,
): void {
  if (differences.length >= MAX_REPLAY_DIFF_LINES || expected === received) return;
  differences.push(
    `${path}: expected ${summarizeReplayPayloadValue(expected)}; received ${summarizeReplayPayloadValue(received)}`,
  );
}

function isPayloadDiffEvidenceClass(value: JsonValue | undefined): boolean {
  return value === "semantic" || value === "cell-frame" || value === "encoder-session";
}

function summarizeReplayDifferenceValue(value: unknown): string {
  if (value === undefined) return "<missing>";
  if (value === null) return "null";
  if (typeof value === "string") {
    return isSafeReplayDiffText(value) ? value : `<text:length=${Math.min(value.length, 512)}>`;
  }
  if (typeof value === "number") return "<number>";
  if (typeof value === "boolean") return "<boolean>";
  if (Array.isArray(value)) return `<array:length=${Math.min(value.length, MAX_TRACE_ENTRIES)}>`;
  return "<object>";
}

function summarizeReplayPayloadValue(value: JsonValue | undefined): string {
  if (value === undefined) return "<missing>";
  if (value === null) return "<payload:null>";
  if (typeof value === "string") return "<payload:text>";
  if (typeof value === "number") return "<payload:number>";
  if (typeof value === "boolean") return "<payload:boolean>";
  if (Array.isArray(value)) return "<payload:array>";
  return "<payload:object>";
}

function isSafeReplayDiffText(value: string): boolean {
  return isUint64Text(value) || isSha256(value) || SAFE_REPLAY_DIFF_TEXT.has(value);
}

function parseInspectorRequest(input: unknown): ScenarioRunnerResult<TraceInspectorRequest> {
  const normalized = copyClosedDataRecord(input, INSPECTOR_REQUEST_KEYS);
  if (
    normalized === null ||
    (!hasExactKeys(normalized, ["requestId", "op"]) &&
      !hasExactKeys(normalized, INSPECTOR_REQUEST_KEYS))
  ) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector request requires a bounded requestId",
    );
  }
  const requestId = normalized.requestId;
  const op = normalized.op;
  const hasIndex = Object.hasOwn(normalized, "index");
  const rawIndex = hasIndex ? normalized.index : undefined;
  if (typeof requestId !== "string" || !isSafeInspectorRequestId(requestId)) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector request requires a bounded requestId",
    );
  }
  if (op !== "snapshot" && op !== "select") {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector request has an unknown operation",
    );
  }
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
  if (op === "snapshot" && hasIndex) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "snapshot requests must not include a selection",
    );
  }
  if (op === "select" && index === undefined) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "select requests require an index or null",
    );
  }
  return scenarioSuccess(
    Object.freeze({
      requestId,
      op,
      ...(index === undefined ? {} : { index }),
    }),
  );
}

function makeInspectorResponse(
  viewer: ReadOnlyTraceViewer | null,
  request: TraceInspectorRequest,
): TraceInspectorResponse {
  try {
    if (viewer === null) {
      return makeInspectorFailureResponse(
        request,
        "trace viewer was not created by the diagnostics trace viewer factory",
      );
    }
    const candidate =
      request.op === "snapshot"
        ? scenarioSuccess(viewer.snapshot())
        : readSelectedTraceSnapshot(viewer, request);
    if (!candidate.ok)
      return makeInspectorFailureResponse(request, "trace viewer rejected inspection");
    const snapshot = normalizeTraceViewerSnapshot(candidate.value);
    if (!snapshot.ok)
      return makeInspectorFailureResponse(request, "trace viewer returned an invalid snapshot");
    return Object.freeze({ requestId: request.requestId, ok: true, snapshot: snapshot.value });
  } catch (cause: unknown) {
    return makeInspectorFailureResponse(request, "trace viewer failed during inspection", cause);
  }
}

function readSelectedTraceSnapshot(
  viewer: ReadOnlyTraceViewer,
  request: TraceInspectorRequest,
): ScenarioRunnerResult<unknown> {
  const result = viewer.select(request.index ?? null);
  if (!isRecord(result) || !result.ok || !("value" in result)) {
    return scenarioFailure(
      "SYTUI_INSPECTOR_FAILURE",
      "unavailable",
      ["a read-only trace viewer success result"],
      ["trace viewer returned an invalid selection result"],
      "recreate the inspector with a compatible read-only trace viewer",
      null,
      diagnosticContext("diagnostics.inspect", undefined, request.requestId),
    );
  }
  return scenarioSuccess(result.value);
}

function makeInspectorFailureResponse(
  request: TraceInspectorRequest,
  received: string,
  cause?: unknown,
): TraceInspectorResponse {
  const failure = scenarioFailure(
    "SYTUI_INSPECTOR_FAILURE",
    "unavailable",
    ["a bounded immutable trace viewer snapshot"],
    [received],
    "keep the host path active and recreate the inspector",
    null,
    diagnosticContext("diagnostics.inspect", cause, request.requestId),
  );
  if (failure.ok) throw new Error("inspector failure unexpectedly succeeded");
  return Object.freeze({ requestId: request.requestId, ok: false, error: failure.error });
}

function normalizeTraceViewerSnapshot(input: unknown): ScenarioRunnerResult<TraceViewerSnapshot> {
  const normalized = normalizeJsonValue(input);
  if (
    !normalized.ok ||
    !isRecord(normalized.value) ||
    !hasExactKeys(normalized.value, SNAPSHOT_KEYS)
  ) {
    return diagnosticFailure(
      "trace viewer snapshot is malformed",
      "return a bounded immutable TraceViewerSnapshot",
      "diagnostics.inspect",
    );
  }
  const selectedIndex = normalized.value.selectedIndex;
  const rows = normalized.value.rows;
  const recordCount = normalized.value.recordCount;
  const gapCount = normalized.value.gapCount;
  if (
    !Array.isArray(rows) ||
    rows.length > MAX_TRACE_ENTRIES ||
    typeof recordCount !== "number" ||
    typeof gapCount !== "number" ||
    !isBoundedInteger(recordCount, 0, MAX_TRACE_ENTRIES) ||
    !isBoundedInteger(gapCount, 0, MAX_TRACE_ENTRIES)
  ) {
    return diagnosticFailure(
      "trace viewer snapshot exceeds its public bounds",
      "return a bounded consistent TraceViewerSnapshot",
      "diagnostics.inspect",
    );
  }
  if (recordCount + gapCount !== rows.length) {
    return diagnosticFailure(
      "trace viewer snapshot has inconsistent selection or counts",
      "return a bounded consistent TraceViewerSnapshot",
      "diagnostics.inspect",
    );
  }
  if (
    (rows.length === 0 && selectedIndex !== null) ||
    (selectedIndex !== null &&
      (typeof selectedIndex !== "number" || !isBoundedInteger(selectedIndex, 0, rows.length - 1)))
  ) {
    return diagnosticFailure(
      "trace viewer snapshot has inconsistent selection or counts",
      "return a bounded consistent TraceViewerSnapshot",
      "diagnostics.inspect",
    );
  }
  const copiedRows: TraceViewerRow[] = [];
  let copiedRecords = 0;
  let copiedGaps = 0;
  let previousSequence = -1n;
  for (const row of rows) {
    if (!isRecord(row) || !hasExactKeys(row, TRACE_VIEWER_ROW_KEYS)) {
      return diagnosticFailure(
        "trace viewer row is malformed",
        "return only bounded immutable trace viewer rows",
        "diagnostics.inspect",
      );
    }
    if (
      (row.kind !== "record" && row.kind !== "gap") ||
      typeof row.sequence !== "string" ||
      typeof row.label !== "string" ||
      typeof row.detail !== "string" ||
      !isSafeViewerText(row.sequence) ||
      !isSafeViewerText(row.label) ||
      !isSafeViewerText(row.detail)
    ) {
      return diagnosticFailure(
        "trace viewer row contains unsafe text",
        "return bounded plain trace viewer text without terminal controls",
        "diagnostics.inspect",
      );
    }
    const sequence = parseUint64(row.sequence);
    if (sequence === null || sequence <= previousSequence) {
      return diagnosticFailure(
        "trace viewer rows are not ordered uint64 sequences",
        "return strictly increasing uint64 trace row sequences",
        "diagnostics.inspect",
      );
    }
    previousSequence = sequence;
    if (row.kind === "record") copiedRecords += 1;
    else copiedGaps += 1;
    copiedRows.push(
      Object.freeze({
        kind: row.kind,
        sequence: row.sequence,
        label: row.label,
        detail: row.detail,
      }),
    );
  }
  if (copiedRecords !== recordCount || copiedGaps !== gapCount) {
    return diagnosticFailure(
      "trace viewer row counts are inconsistent",
      "return accurate bounded trace viewer row counts",
      "diagnostics.inspect",
    );
  }
  return scenarioSuccess(
    Object.freeze({
      selectedIndex,
      rows: Object.freeze(copiedRows),
      recordCount,
      gapCount,
    }),
  );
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
    code === "SYTUI_INSPECTOR_BACKPRESSURE" || code === "SYTUI_INSPECTOR_DISCONNECTED"
      ? "unavailable"
      : "invalid-input",
    ["a bounded read-only inspector request"],
    [received],
    code === "SYTUI_INSPECTOR_DISCONNECTED"
      ? "reconnect the inspector without changing the host session"
      : "repair the inspector request without changing the host session",
    null,
    diagnosticContext("diagnostics.inspect"),
  );
}

function normalizeInspectorPumpLimit(value: unknown): ScenarioRunnerResult<number> {
  if (typeof value !== "number" || !isBoundedInteger(value, 1, MAX_INSPECTOR_RESPONSES)) {
    return inspectorFailure(
      "SYTUI_INSPECTOR_MALFORMED",
      "inspector pump limit must be a bounded positive safe integer",
    );
  }
  return scenarioSuccess(value);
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

function copyClosedDataRecord(
  input: unknown,
  allowedKeys: readonly string[],
): Readonly<Record<string, unknown>> | null {
  if (!isRecord(input)) return null;
  try {
    const prototype = Reflect.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) return null;
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const output: Record<string, unknown> = {};
    Object.setPrototypeOf(output, null);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== "string" || !allowedKeys.includes(key)) return null;
      const descriptorEntry = Object.getOwnPropertyDescriptor(descriptors, key);
      const descriptor: unknown =
        descriptorEntry !== undefined && "value" in descriptorEntry ? descriptorEntry.value : null;
      if (
        !isRecord(descriptor) ||
        !descriptor.enumerable ||
        !Object.hasOwn(descriptor, "value") ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        return null;
      }
      Object.defineProperty(output, key, {
        configurable: false,
        enumerable: true,
        value: descriptor.value,
        writable: false,
      });
    }
    return Object.freeze(output);
  } catch {
    return null;
  }
}

function isLibraryTraceViewer(value: unknown): value is ReadOnlyTraceViewer {
  return isObject(value) && LIBRARY_TRACE_VIEWERS.has(value);
}

function isSafeInspectorRequestId(value: string): boolean {
  return (
    IDENTIFIER_PATTERN.test(value) && isSafeViewerText(value) && redactText(value, "full") === value
  );
}

function settleInFlightSend(
  inFlight: Map<number, InFlightInspectorSend>,
  sendId: number,
  rejected: boolean,
  recordTransportFailure: () => void,
): void {
  const entry = inFlight.get(sendId);
  if (entry === undefined || entry.settled) return;
  entry.settled = true;
  if (rejected && !entry.terminalized) recordTransportFailure();
  inFlight.delete(sendId);
}

function diagnosticFailure(
  received: string,
  remedy: string,
  operation: "diagnostics.doctor" | "diagnostics.inspect" | "diagnostics.trace",
): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_DIAGNOSTIC_INVALID",
    "invalid-input",
    ["a bounded deterministic diagnostic input"],
    [received],
    remedy,
    null,
    diagnosticContext(operation),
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
      diagnosticContext("diagnostics.doctor", cause),
    );
  }
}

function parseUint64(value: string): bigint | null {
  if (!UINT64_PATTERN.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= UINT64_MAX ? parsed : null;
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

function diagnosticContext(
  operation: "diagnostics.doctor" | "diagnostics.inspect" | "diagnostics.trace",
  cause?: unknown,
  correlationId: string | null = null,
) {
  return {
    operation,
    contractId: "traces" as const,
    contractRevision: "0.2" as const,
    correlationId,
    cause: cause === undefined ? null : redactedCauseMetadata(cause),
  };
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function isSafeViewerText(value: string): boolean {
  if (value.length > 512) return false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069)
    ) {
      return false;
    }
  }
  return true;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonArray(value: unknown): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function sortStrings(values: string[]): void {
  for (let index = 1; index < values.length; index += 1) {
    const current = values[index];
    if (current === undefined) continue;
    let insertion = index - 1;
    while (insertion >= 0 && (values[insertion] ?? "") > current) {
      values[insertion + 1] = values[insertion] ?? "";
      insertion -= 1;
    }
    values[insertion + 1] = current;
  }
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return isObject(value) && !Array.isArray(value);
}
