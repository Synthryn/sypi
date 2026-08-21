import {
  normalizeJsonValue,
  redactedCauseMetadata,
  serializeCanonicalJson,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import {
  EVIDENCE_CLASSES,
  MAX_TRACE_ENTRIES,
  REPLAY_EVIDENCE_KEYS,
  REPLAY_EVENT_KEYS,
  REPLAY_HASH_KEYS,
  REPLAY_RESULT_KEYS,
  REPLAY_VIEWPORT_KEYS,
  SAFE_REPLAY_DIFF_TEXT,
  hashJson,
  hasExactKeys,
  isBoundedInteger,
  isJsonArray,
  isJsonObject,
  parseUint64,
} from "./diagnostics-shared.ts";
import type { ScenarioRunnerResult } from "./types.ts";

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
