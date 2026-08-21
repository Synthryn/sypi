import { validateContractValue } from "@sytui/spec";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import {
  LIBRARY_TRACE_VIEWERS,
  MAX_TRACE_ENTRIES,
  diagnosticContext,
  diagnosticFailure,
  isTraceGap,
  isTraceRecord,
  parseUint64,
} from "./diagnostics-shared.ts";
import type { ScenarioRunnerResult } from "./types.ts";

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
