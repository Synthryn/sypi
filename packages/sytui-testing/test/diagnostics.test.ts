import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import type { TraceRecord } from "@sytui/spec";

import {
  createPhaseProfiler,
  createTraceInspector,
  createTraceViewer,
  formatReplayDiff,
  loadScenario,
  replayScenario,
  runDoctor,
  serializeReplayArtifact,
  type ReadOnlyTraceViewer,
  type ScenarioRunnerResult,
  type TraceInspectorResponse,
} from "../src/index.ts";

const scenarioCase = canonicalValues.cases.find((entry) => entry.id === "scenario");
if (scenarioCase === undefined) throw new Error("canonical scenario fixture is missing");
const scenario = requireSuccess(loadScenario(scenarioCase.value)).value;
const firstCapability = scenario.capabilitySnapshot.evidence.at(0);
if (firstCapability === undefined) throw new Error("scenario fixture has no capability evidence");

const traceRecord: TraceRecord = {
  spec: { contractId: "traces", revision: "0.2" },
  traceSchema: "0.1",
  contractHash: "a".repeat(64),
  buildHash: "b".repeat(64),
  sessionId: "1",
  runId: "1",
  sequence: "0",
  monotonicMicros: "0",
  semanticRevision: "0",
  frameId: null,
  routeGeneration: "1",
  boundary: "renderer",
  direction: "internal",
  eventKind: "frame",
  phase: "layout",
  result: "completed",
  errorCode: null,
  viewport: { columns: 80, rows: 24 },
  capabilityProfileHash: "c".repeat(64),
  unicodeProfileHash: "d".repeat(64),
  themeHash: "e".repeat(64),
  queueDepth: 0,
  bytesAttempted: 0,
  bytesAccepted: 0,
  droppedTraceRecords: 0,
};

describe("SyTUI replay and diagnostics", () => {
  it("keeps replay artifacts deterministic and diffs readable", () => {
    const first = requireSuccess(replayScenario(scenario));
    const second = requireSuccess(replayScenario({ ...scenario, expectedOutcome: "completed" }));
    const artifact = requireSuccess(serializeReplayArtifact(first));

    expect(artifact).toBe(requireSuccess(serializeReplayArtifact(first)));
    expect(artifact).not.toContain("terminal bytes");
    expect(formatReplayDiff(first, second)).toContain("outcome");
  });

  it("redacts evidence payloads by default and bounds payload strings", () => {
    const result = requireSuccess(
      replayScenario(scenario, {
        target: {
          dispatch: () => ({
            ok: true,
            value: {
              evidence: [
                {
                  class: "semantic",
                  payload: { password: "secret-value", message: "x".repeat(500) },
                },
              ],
            },
          }),
        },
      }),
    );
    const payload = JSON.stringify(result.evidence);

    expect(payload).not.toContain("secret-value");
    expect(payload).toContain("<redacted>");
    expect(payload).toContain("<text:length=500>");
  });

  it("profiles injected phases without ambient time", () => {
    let now = "10";
    const profiler = requireSuccess(createPhaseProfiler({ nowMicros: () => now }));
    const span = requireSuccess(profiler.start("layout"));
    now = "25";
    expect(requireSuccess(profiler.end(span))).toMatchObject({
      phase: "layout",
      calls: 1,
      durationMicros: "15",
    });
    expect(profiler.snapshot()).toMatchObject({ openSpanCount: 0 });
    expect(
      profiler.snapshot().measurements.find((entry) => entry.phase === "layout"),
    ).toMatchObject({
      calls: 1,
      durationMicros: "15",
    });
  });

  it("reports route, capability, and Unicode doctor findings", () => {
    const diagnosticScenario = {
      ...scenario,
      capabilitySnapshot: {
        ...scenario.capabilitySnapshot,
        evidence: [
          {
            ...firstCapability,
            state: "unknown" as const,
            conflict: true,
          },
        ],
      },
    };
    const report = requireSuccess(runDoctor(diagnosticScenario));

    expect(report.status).toBe("attention");
    expect(report.findings.map((finding) => finding.code)).toContain("capability-unknown");
    expect(report.findings.map((finding) => finding.code)).toContain("capability-conflict");
    expect(report.findings.map((finding) => finding.area)).toContain("route");
    expect(report.findings.map((finding) => finding.area)).toContain("unicode");
  });

  it("provides a read-only trace viewer with bounded selection", () => {
    const viewer = requireSuccess(createTraceViewer([traceRecord]));

    expect(viewer.render()).toContain("internal layout frame");
    expect(requireSuccess(viewer.select(0)).selectedIndex).toBe(0);
    expect(requireError(viewer.select(2)).code).toBe("SYTUI_DIAGNOSTIC_INVALID");
  });

  it("isolates malformed, disconnected, backpressured, and crashing inspectors", () => {
    const viewer = requireSuccess(createTraceViewer([traceRecord]));
    const sent: TraceInspectorResponse[] = [];
    const inspector = createTraceInspector(viewer, {
      maxPendingRequests: 1,
      send: (response) => {
        sent.push(response);
        throw new Error("transport disconnected");
      },
    });

    expect(requireError(inspector.submit({ op: "snapshot" })).code).toBe(
      "SYTUI_INSPECTOR_MALFORMED",
    );
    expect(requireSuccess(inspector.submit({ requestId: "one", op: "snapshot" }))).toMatchObject({
      accepted: true,
      pendingRequests: 1,
    });
    expect(requireError(inspector.submit({ requestId: "two", op: "snapshot" })).code).toBe(
      "SYTUI_INSPECTOR_BACKPRESSURE",
    );
    expect(requireSuccess(inspector.pump())).toHaveLength(1);
    expect(sent[0]?.ok).toBe(true);
    expect(inspector.state()).toMatchObject({
      disconnected: true,
      pendingRequests: 0,
      transportFailures: 1,
    });
    expect(requireError(inspector.submit({ requestId: "three", op: "snapshot" })).code).toBe(
      "SYTUI_INSPECTOR_DISCONNECTED",
    );

    const crashingViewer: ReadOnlyTraceViewer = {
      render: () => "",
      select: () => {
        throw new Error("viewer crash");
      },
      snapshot: () => {
        throw new Error("viewer crash");
      },
    };
    const crashing = createTraceInspector(crashingViewer);
    requireSuccess(crashing.submit({ requestId: "crash", op: "snapshot" }));
    const response = requireSuccess(crashing.pump())[0];
    expect(response).toMatchObject({ ok: false, error: { code: "SYTUI_INSPECTOR_FAILURE" } });
  });
});

function requireError<Value>(result: ScenarioRunnerResult<Value>) {
  if (result.ok) throw new Error("expected a scenario runner failure");
  return result.error;
}

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}
