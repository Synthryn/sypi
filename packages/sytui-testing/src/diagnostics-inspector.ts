import { normalizeJsonValue } from "@sytui/spec";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import {
  INSPECTOR_REQUEST_KEYS,
  LIBRARY_TRACE_VIEWERS,
  MAX_INSPECTOR_QUEUE,
  MAX_INSPECTOR_RESPONSES,
  MAX_TRACE_ENTRIES,
  SNAPSHOT_KEYS,
  TRACE_VIEWER_ROW_KEYS,
  copyClosedDataRecord,
  diagnosticContext,
  diagnosticFailure,
  hasExactKeys,
  isBoundedInteger,
  isObject,
  isPromiseLike,
  isRecord,
  isSafeInspectorRequestId,
  isSafeViewerText,
  parseUint64,
} from "./diagnostics-shared.ts";
import type { ScenarioRunnerError, ScenarioRunnerResult } from "./types.ts";
import type {
  ReadOnlyTraceViewer,
  TraceViewerRow,
  TraceViewerSnapshot,
} from "./diagnostics-viewer.ts";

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

function isLibraryTraceViewer(value: unknown): value is ReadOnlyTraceViewer {
  return isObject(value) && LIBRARY_TRACE_VIEWERS.has(value);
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
