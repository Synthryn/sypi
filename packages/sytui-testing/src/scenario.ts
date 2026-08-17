import {
  canonicalizeContractValue,
  normalizeJsonValue,
  parseJsonStrict,
  redactedCauseMetadata,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type JsonObject,
  type JsonValue,
  type ScenarioEvent,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { isScenario } from "./guards.ts";
import {
  EVIDENCE_CLASSES,
  type EvidenceArtifact,
  type EvidenceClass,
  type LoadedScenario,
  type ReplayEventRecord,
  type ReplayEventStatus,
  type ReplayEvidenceObservation,
  type ReplayOptions,
  type ReplayOutcome,
  type ReplayResult,
  type ReplayTarget,
  type ScenarioRunnerResult,
} from "./types.ts";

const UINT64_MASK = (1n << 64n) - 1n;
const RANDOM_FALLBACK_SEED = 0x9e3779b97f4a7c15n;
const MAX_EVIDENCE_OBSERVATIONS = 256;
const LOADED_SCENARIOS = new WeakSet();

const DEFAULT_REPLAY_TARGET: ReplayTarget = Object.freeze({
  dispatch: () => scenarioSuccess(Object.freeze({})),
});

const EVIDENCE_AUTHORITIES: Readonly<Record<EvidenceClass, string>> = Object.freeze({
  semantic: "SemanticSnapshot and ordered semantic trace",
  "cell-frame": "immutable complete CellFrame",
  "encoder-session": "TerminalTransaction and bytes at a named boundary",
  "input-parser-pty": "chunked byte trace and normalized events",
  "route-multiplexer": "boundary-labeled RouteTrace",
  "pixel-physical": "profile manifest and physical capture",
  accessibility: "AccessibilitySnapshot, text projection, and action trace",
  security: "threat fixture and policy/recovery record",
  adapter: "normalized scene, event, and lifecycle trace",
});

export function loadScenario(input: unknown): ScenarioRunnerResult<LoadedScenario> {
  const parsed = typeof input === "string" ? parseJsonStrict(input) : normalizeJsonValue(input);
  if (!parsed.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a valid scenarios:0.2 JSON value"],
      ["malformed or non-JSON input"],
      "send a complete Scenario value that matches the closed scenarios:0.2 schema",
      parsed.error.code,
    );
  }

  const validated = validateContractValue("Scenario", parsed.value);
  if (!validated.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a closed scenarios:0.2 value"],
      ["schema validation failure"],
      "repair the scenario schema fields and resend the complete scenario",
      validated.error.code,
    );
  }
  if (!isScenario(validated.value)) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a normalized Scenario value"],
      ["unexpected validated shape"],
      "use the published Scenario schema and regenerate the scenario fixture",
    );
  }

  const canonical = canonicalizeContractValue("Scenario", validated.value);
  if (!canonical.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a canonicalizable Scenario value"],
      ["canonicalization failure"],
      "repair the scenario value before replay",
      canonical.error.code,
    );
  }

  const loaded = Object.freeze({
    value: validated.value,
    canonicalJson: canonical.value.canonicalJson,
    scenarioHash: canonical.value.sha256,
  });
  LOADED_SCENARIOS.add(loaded);
  return scenarioSuccess(loaded);
}

export function serializeScenario(
  input: unknown,
): ScenarioRunnerResult<Readonly<{ canonicalJson: string; scenarioHash: string }>> {
  const loaded = loadScenario(input);
  if (!loaded.ok) return loaded;
  return scenarioSuccess(
    Object.freeze({
      canonicalJson: loaded.value.canonicalJson,
      scenarioHash: loaded.value.scenarioHash,
    }),
  );
}

export class SeededRandom {
  #state: bigint;

  constructor(seed: string) {
    const parsed = BigInt(seed);
    this.#state = parsed === 0n ? RANDOM_FALLBACK_SEED : parsed & UINT64_MASK;
  }

  nextUint64(): bigint {
    let state = this.#state;
    state ^= (state << 13n) & UINT64_MASK;
    state ^= state >> 7n;
    state ^= (state << 17n) & UINT64_MASK;
    this.#state = state & UINT64_MASK;
    return this.#state;
  }
}

export class VirtualClock {
  #micros: bigint;

  constructor(initialMicros = "0") {
    this.#micros = BigInt(initialMicros);
  }

  get nowMicros(): string {
    return this.#micros.toString();
  }

  advanceTo(nextMicros: string): ScenarioRunnerResult<string> {
    const next = BigInt(nextMicros);
    if (next < this.#micros) {
      return scenarioFailure(
        "SYTUI_SCENARIO_ORDER_INVALID",
        "invalid-input",
        [`virtual time at least ${this.#micros.toString()}`],
        [`virtual time ${next.toString()}`],
        "order scenario events by nondecreasing virtual time",
      );
    }
    this.#micros = next;
    return scenarioSuccess(this.nowMicros);
  }
}

export function replayScenario(
  input: unknown,
  options: ReplayOptions = {},
): ScenarioRunnerResult<ReplayResult> {
  const source = isLoadedScenario(input) ? input.value : input;
  const loaded = loadScenario(source);
  if (!loaded.ok) return loaded;

  const scenario = loaded.value.value;
  const target = options.target ?? DEFAULT_REPLAY_TARGET;
  const clock = new VirtualClock();
  const random = new SeededRandom(scenario.seed);
  let lastSequence = -1n;
  let routeGeneration = BigInt(scenario.routeEvidence.routeGeneration);
  let viewport = scenario.initialViewport;
  let outputCapacityBytes: number | null = null;
  let sawFailure = false;
  let sawDesynchronization = false;
  let sawUnavailable = false;
  let closeReason: "cancelled" | "failure" | "normal" | null = null;
  let closed = false;
  const eventRecords: ReplayEventRecord[] = [];
  const evidenceObservations: ReplayEvidenceObservation[] = [];
  for (const event of scenario.events) {
    if (closed) {
      return scenarioFailure(
        "SYTUI_SCENARIO_ORDER_INVALID",
        "invalid-input",
        ["no events after the first close event"],
        [`event kind ${event.kind} after close`],
        "move close to the final event or remove later events",
      );
    }
    const sequence = BigInt(event.sequence);
    if (sequence <= lastSequence) {
      return scenarioFailure(
        "SYTUI_SCENARIO_ORDER_INVALID",
        "invalid-input",
        [`event sequence greater than ${lastSequence.toString()}`],
        [`event sequence ${sequence.toString()}`],
        "order scenario events by strictly increasing sequence",
      );
    }
    lastSequence = sequence;

    const advanced = clock.advanceTo(event.virtualTimeMicros);
    if (!advanced.ok) return advanced;

    let status: ReplayEventStatus = "accepted";
    switch (event.kind) {
      case "input":
        break;
      case "resize":
        viewport = { columns: event.columns, rows: event.rows };
        routeGeneration = BigInt(event.routeGeneration);
        break;
      case "output-capacity":
        outputCapacityBytes = event.bytes;
        break;
      case "external-result":
        if (
          event.outcome === "unavailable" ||
          (options.unavailableResultIds?.includes(event.resultId) ?? false)
        ) {
          status = "unavailable";
          sawUnavailable = true;
        } else if (event.outcome === "failed") {
          status = "failed";
          sawFailure = true;
        } else if (event.outcome === "cancelled") {
          status = "cancelled";
        }
        break;
      case "fault":
        status = "failed";
        sawFailure = true;
        sawDesynchronization =
          event.boundary === "route" ||
          event.boundary === "terminal" ||
          event.boundary === "writer";
        break;
      case "close":
        closeReason = event.reason;
        if (event.reason === "failure") sawFailure = true;
        break;
    }

    const randomSample = random.nextUint64().toString();
    const dispatchContext = Object.freeze({
      nowMicros: clock.nowMicros,
      randomSample,
      viewport: Object.freeze({ ...viewport }),
      routeGeneration: routeGeneration.toString(),
      outputCapacityBytes,
    });
    let dispatched: ReturnType<ReplayTarget["dispatch"]>;
    try {
      dispatched = target.dispatch(event, dispatchContext);
    } catch (error: unknown) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["a replay target that returns a typed result"],
        ["replay target threw during dispatch"],
        "repair the replay target to return a typed failure instead of throwing",
        null,
        { operation: "scenario.replay", cause: redactedCauseMetadata(error) },
      );
    }
    if (!dispatched.ok) return dispatched;
    status = mergeEventStatus(status, dispatched.value.status);
    const appendedEvidence = appendEvidenceObservations(
      evidenceObservations,
      dispatched.value.evidence,
    );
    if (!appendedEvidence.ok) return appendedEvidence;
    if (status === "failed") sawFailure = true;
    if (status === "cancelled") sawFailure = true;
    if (status === "unavailable") sawUnavailable = true;
    if (event.kind === "close") closed = true;
    const record: ReplayEventRecord = Object.freeze({
      sequence: event.sequence,
      virtualTimeMicros: event.virtualTimeMicros,
      kind: event.kind,
      status,
      randomSample,
    });
    eventRecords.push(record);
  }

  const outcome = resolveOutcome(sawFailure, sawDesynchronization, sawUnavailable, closeReason);
  const evidence = EVIDENCE_CLASSES.map((evidenceClass) =>
    createEvidenceArtifact(evidenceClass, evidenceObservations, options),
  );
  const hashes = Object.freeze({
    semanticHash: findHash(evidence, "semantic"),
    cellFrameHash: findHash(evidence, "cell-frame"),
    transactionHash: findHash(evidence, "encoder-session"),
    traceHash: findHash(evidence, "input-parser-pty"),
  });
  const artifactHash = hashJson(
    evidence.map((artifact) => ({
      class: artifact.class,
      hash: artifact.hash,
      status: artifact.status,
    })),
  );
  return scenarioSuccess(
    Object.freeze({
      scenarioHash: loaded.value.scenarioHash,
      outcome,
      expectedOutcome: scenario.expectedOutcome,
      outcomeMatches: outcome === scenario.expectedOutcome,
      hashes,
      artifactHash,
      evidence: Object.freeze(evidence),
      events: Object.freeze(eventRecords),
      finalVirtualTimeMicros: clock.nowMicros,
      finalRouteGeneration: routeGeneration.toString(),
      finalViewport: Object.freeze({ ...viewport }),
      closeReason,
    }),
  );
}

function createEvidenceArtifact(
  evidenceClass: EvidenceClass,
  observations: readonly ReplayEvidenceObservation[],
  options: ReplayOptions,
): EvidenceArtifact {
  const unavailable = options.unavailableClasses?.includes(evidenceClass) ?? false;
  const unsupported = options.unsupportedClasses?.includes(evidenceClass) ?? false;
  const requestedStatus = unavailable ? "unavailable" : unsupported ? "unsupported" : "emitted";
  const classObservations = observations.filter(
    (observation) => observation.class === evidenceClass,
  );
  if (requestedStatus !== "emitted" || classObservations.length === 0) {
    const status = requestedStatus === "emitted" ? "unavailable" : requestedStatus;
    return Object.freeze({ class: evidenceClass, status, hash: null, payload: null });
  }
  const payload: JsonObject = {
    authority: EVIDENCE_AUTHORITIES[evidenceClass],
    class: evidenceClass,
    observations: classObservations.map((observation) => observation.payload),
  };
  return Object.freeze({
    class: evidenceClass,
    status: "emitted",
    hash: hashJson(payload),
    payload: Object.freeze(payload),
  });
}

function mergeEventStatus(
  current: ReplayEventStatus,
  next: ReplayEventStatus | undefined,
): ReplayEventStatus {
  if (next === undefined) return current;
  if (current === "unavailable" || next === "unavailable") return "unavailable";
  if (current === "failed" || next === "failed") return "failed";
  if (current === "cancelled" || next === "cancelled") return "cancelled";
  return "accepted";
}

function appendEvidenceObservations(
  target: ReplayEvidenceObservation[],
  observations: readonly ReplayEvidenceObservation[] | undefined,
): ScenarioRunnerResult<null> {
  if (observations === undefined) return scenarioSuccess(null);
  for (const observation of observations) {
    const candidate: unknown = observation;
    if (!isRecord(candidate) || !isEvidenceClass(candidate.class)) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["evidence observations with a known class"],
        ["malformed replay target evidence"],
        "return one of the published evidence classes from the replay target",
        null,
        { operation: "scenario.replay" },
      );
    }
    if (target.length >= MAX_EVIDENCE_OBSERVATIONS) {
      return scenarioFailure(
        "SYTUI_SCENARIO_UNSUPPORTED",
        "unavailable",
        [`at most ${MAX_EVIDENCE_OBSERVATIONS} evidence observations`],
        [`${target.length + 1} evidence observations`],
        "reduce target evidence observations and replay again",
        null,
        { operation: "scenario.replay" },
      );
    }
    const normalized = normalizeJsonValue(candidate.payload);
    if (!normalized.ok) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["JSON-compatible evidence payload"],
        ["non-JSON evidence payload"],
        "return a bounded JSON evidence payload from the replay target",
        normalized.error.code,
        { operation: "scenario.replay" },
      );
    }
    target.push({ class: candidate.class, payload: normalized.value });
  }
  return scenarioSuccess(null);
}

function isEvidenceClass(value: unknown): value is EvidenceClass {
  return typeof value === "string" && EVIDENCE_CLASSES.some((candidate) => candidate === value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findHash(
  evidence: readonly EvidenceArtifact[],
  evidenceClass: EvidenceClass,
): string | null {
  return evidence.find((artifact) => artifact.class === evidenceClass)?.hash ?? null;
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function resolveOutcome(
  sawFailure: boolean,
  sawDesynchronization: boolean,
  sawUnavailable: boolean,
  closeReason: "cancelled" | "failure" | "normal" | null,
): ReplayOutcome {
  if (sawUnavailable) return "unavailable";
  if (sawDesynchronization) return "desynchronized";
  if (sawFailure || closeReason === "failure" || closeReason === "cancelled") return "failed";
  return closeReason === "normal" ? "closed" : "completed";
}

export function isLoadedScenario(value: unknown): value is LoadedScenario {
  return typeof value === "object" && value !== null && LOADED_SCENARIOS.has(value);
}

export function scenarioEventJson(event: ScenarioEvent): JsonObject {
  return {
    kind: event.kind,
    sequence: event.sequence,
    virtualTimeMicros: event.virtualTimeMicros,
  };
}
