import type { JsonValue, Scenario, ScenarioEvent } from "@sytui/spec";

export type ScenarioRunnerErrorCode =
  | "SYTUI_SCENARIO_INVALID"
  | "SYTUI_SCENARIO_ORDER_INVALID"
  | "SYTUI_SCENARIO_UNAVAILABLE"
  | "SYTUI_SCENARIO_UNSUPPORTED"
  | "SYTUI_SCENARIO_MINIMIZATION_BUDGET"
  | "SYTUI_DIAGNOSTIC_INVALID"
  | "SYTUI_INSPECTOR_MALFORMED"
  | "SYTUI_INSPECTOR_BACKPRESSURE"
  | "SYTUI_INSPECTOR_DISCONNECTED"
  | "SYTUI_INSPECTOR_FAILURE"
  | "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED";

export type ScenarioRunnerOperation =
  | "scenario.load"
  | "scenario.clock"
  | "scenario.replay"
  | "scenario.diff"
  | "scenario.minimize"
  | "diagnostics.doctor"
  | "diagnostics.trace"
  | "diagnostics.inspect"
  | "golden.update";

export type ScenarioRunnerErrorClass = "invalid-input" | "unavailable" | "unsupported";

export interface ScenarioRunnerError {
  readonly code: ScenarioRunnerErrorCode;
  readonly class: ScenarioRunnerErrorClass;
  readonly operation: ScenarioRunnerOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "bounded" | "never";
  readonly terminalOutcome:
    | "cancelled"
    | "completed"
    | "desynchronized"
    | "failed"
    | "rejected"
    | "unavailable";
  readonly contractId: "scenarios" | "traces" | null;
  readonly contractRevision: "0.2" | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ScenarioRunnerCause | null;
  readonly redacted: true;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly causeCode: string | null;
}

export interface ScenarioRunnerCause {
  readonly kind: "error" | "unknown";
  readonly name: "Error" | "unknown";
  readonly messageLength: number | null;
  readonly redacted: true;
}

export type ScenarioRunnerResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: ScenarioRunnerError }>;

export interface LoadedScenario {
  readonly value: Scenario;
  readonly canonicalJson: string;
  readonly scenarioHash: string;
}

export type EvidenceClass =
  | "semantic"
  | "cell-frame"
  | "encoder-session"
  | "input-parser-pty"
  | "route-multiplexer"
  | "pixel-physical"
  | "accessibility"
  | "security"
  | "adapter";

export const EVIDENCE_CLASSES: readonly EvidenceClass[] = Object.freeze([
  "semantic",
  "cell-frame",
  "encoder-session",
  "input-parser-pty",
  "route-multiplexer",
  "pixel-physical",
  "accessibility",
  "security",
  "adapter",
]);

export type EvidenceStatus = "emitted" | "unavailable" | "unsupported";

export interface EvidenceArtifact {
  readonly class: EvidenceClass;
  readonly status: EvidenceStatus;
  readonly hash: string | null;
  readonly payload: JsonValue | null;
}

export interface ReplayHashes {
  readonly semanticHash: string | null;
  readonly cellFrameHash: string | null;
  readonly transactionHash: string | null;
  readonly traceHash: string | null;
}

export type ReplayOutcome = "closed" | "completed" | "desynchronized" | "failed" | "unavailable";

export type ReplayEventStatus = "accepted" | "cancelled" | "failed" | "unavailable";

export interface ReplayEventRecord {
  readonly sequence: string;
  readonly virtualTimeMicros: string;
  readonly kind: ScenarioEvent["kind"];
  readonly status: ReplayEventStatus;
  readonly randomSample: string;
}

export interface ReplayScenarioContext {
  readonly scenarioId: string;
  readonly contractHash: string;
  readonly seed: string;
  readonly unicodeProfileHash: string;
  readonly themeHash: string;
  readonly routeEvidence: Scenario["routeEvidence"];
  readonly capabilitySnapshot: Scenario["capabilitySnapshot"];
}

export interface ReplayDispatchContext {
  readonly nowMicros: string;
  readonly randomSample: string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly routeGeneration: string;
  readonly outputCapacityBytes: number | null;
  readonly scenario: ReplayScenarioContext;
}

export interface ReplayEvidenceObservation {
  readonly class: EvidenceClass;
  readonly payload: JsonValue;
}

export interface ReplayTargetResult {
  readonly status?: ReplayEventStatus;
  readonly evidence?: readonly ReplayEvidenceObservation[];
}

export interface ReplayTarget {
  readonly dispatch: (event: ScenarioEvent, context: ReplayDispatchContext) => unknown;
}

export interface ReplayOptions {
  readonly target?: ReplayTarget;
  readonly unavailableClasses?: readonly EvidenceClass[];
  readonly unsupportedClasses?: readonly EvidenceClass[];
  readonly unavailableResultIds?: readonly string[];
  readonly privacyMode?: "redacted" | "full";
}

export interface ReplayResult {
  readonly scenarioHash: string;
  readonly outcome: ReplayOutcome;
  readonly expectedOutcome: Scenario["expectedOutcome"];
  readonly outcomeMatches: boolean;
  readonly hashes: ReplayHashes;
  readonly artifactHash: string;
  readonly evidence: readonly EvidenceArtifact[];
  readonly events: readonly ReplayEventRecord[];
  readonly finalVirtualTimeMicros: string;
  readonly finalRouteGeneration: string;
  readonly finalViewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly closeReason: "cancelled" | "failure" | "normal" | null;
}

export interface StructuralDifference {
  readonly path: string;
  readonly kind: "added" | "changed" | "removed";
  readonly expectedPresent: boolean;
  readonly receivedPresent: boolean;
  readonly expected: string | null;
  readonly received: string | null;
}

export interface StructuralDiffResult {
  readonly equal: boolean;
  readonly differences: readonly StructuralDifference[];
}

export interface HashComparison {
  readonly equal: boolean;
  readonly differences: readonly StructuralDifference[];
}

export interface GoldenUpdateAuthorization {
  readonly reason: string;
  readonly contractRevision: string;
  readonly profileVersion: string;
  readonly reviewedDiff: boolean;
}

export interface GoldenArtifact {
  readonly authorization: GoldenUpdateAuthorization;
  readonly scenario: Scenario;
  readonly canonicalJson: string;
  readonly sha256: string;
}
