import type { JsonValue, Scenario, ScenarioEvent } from "@sytui/spec";

export type ScenarioRunnerErrorCode =
  | "SYTUI_SCENARIO_INVALID"
  | "SYTUI_SCENARIO_ORDER_INVALID"
  | "SYTUI_SCENARIO_UNAVAILABLE"
  | "SYTUI_SCENARIO_UNSUPPORTED"
  | "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED";

export type ScenarioRunnerErrorClass = "invalid-input" | "unavailable" | "unsupported";

export interface ScenarioRunnerError {
  readonly code: ScenarioRunnerErrorCode;
  readonly class: ScenarioRunnerErrorClass;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly causeCode: string | null;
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

export interface ReplayOptions {
  readonly unavailableClasses?: readonly EvidenceClass[];
  readonly unsupportedClasses?: readonly EvidenceClass[];
  readonly unavailableResultIds?: readonly string[];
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
}

export interface GoldenArtifact {
  readonly authorization: GoldenUpdateAuthorization;
  readonly scenario: Scenario;
  readonly canonicalJson: string;
  readonly sha256: string;
}
