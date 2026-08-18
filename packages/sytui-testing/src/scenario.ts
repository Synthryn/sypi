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
  type Scenario,
  type ScenarioEvent,
} from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { isScenario } from "./guards.ts";
import { isPrivacyMode, redactJsonValue, type PrivacyMode } from "./privacy.ts";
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
  type ReplayTargetResult,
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

function createReplayScenarioContext(scenario: Scenario) {
  return Object.freeze({
    scenarioId: scenario.scenarioId,
    contractHash: scenario.contractHash,
    seed: scenario.seed,
    unicodeProfileHash: scenario.unicodeProfileHash,
    themeHash: scenario.themeHash,
    routeEvidence: Object.freeze({
      ...scenario.routeEvidence,
      topology: Object.freeze(
        scenario.routeEvidence.topology.map((hop) => Object.freeze({ ...hop })),
      ),
    }),
    capabilitySnapshot: Object.freeze({
      ...scenario.capabilitySnapshot,
      evidence: Object.freeze(
        scenario.capabilitySnapshot.evidence.map((entry) => Object.freeze({ ...entry })),
      ),
    }),
  });
}

export class SeededRandom {
  #state: bigint;

  private constructor(seed: bigint) {
    this.#state = seed === 0n ? RANDOM_FALLBACK_SEED : seed;
  }

  static create(seed: string): ScenarioRunnerResult<SeededRandom> {
    const parsed = parseUint64(seed, "seed", "scenario.replay");
    if (!parsed.ok) return parsed;
    return scenarioSuccess(new SeededRandom(parsed.value));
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

  private constructor(initialMicros: bigint) {
    this.#micros = initialMicros;
  }

  static create(initialMicros = "0"): ScenarioRunnerResult<VirtualClock> {
    const parsed = parseUint64(initialMicros, "initial virtual time", "scenario.clock");
    if (!parsed.ok) return parsed;
    return scenarioSuccess(new VirtualClock(parsed.value));
  }

  get nowMicros(): string {
    return this.#micros.toString();
  }

  advanceTo(nextMicros: string): ScenarioRunnerResult<string> {
    const parsed = parseUint64(nextMicros, "virtual time", "scenario.clock");
    if (!parsed.ok) return parsed;
    const next = parsed.value;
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

const UINT64_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;

function parseUint64(
  input: string,
  label: string,
  operation: "scenario.clock" | "scenario.replay",
): ScenarioRunnerResult<bigint> {
  if (typeof input !== "string" || !UINT64_PATTERN.test(input)) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      [`${label} as a non-negative uint64 string`],
      [typeof input === "string" ? input : "non-string value"],
      `provide ${label} as a decimal uint64 string`,
      null,
      { operation },
    );
  }
  try {
    const value = BigInt(input);
    if (value > UINT64_MASK) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        [`${label} at most ${UINT64_MASK.toString()}`],
        [input],
        `provide ${label} within the uint64 range`,
        null,
        { operation },
      );
    }
    return scenarioSuccess(value);
  } catch (error: unknown) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      [`${label} as a decimal uint64 string`],
      ["unparseable numeric value"],
      `provide ${label} as a decimal uint64 string`,
      null,
      { operation, cause: redactedCauseMetadata(error) },
    );
  }
}

export function replayScenario(
  input: unknown,
  options: ReplayOptions = {},
): ScenarioRunnerResult<ReplayResult> {
  const source = isLoadedScenario(input) ? input.value : input;
  const loaded = loadScenario(source);
  if (!loaded.ok) return loaded;
  const normalizedOptions = normalizeReplayOptions(options);
  if (!normalizedOptions.ok) return normalizedOptions;

  const scenario = loaded.value.value;
  const target = normalizedOptions.value.target;
  const clockResult = VirtualClock.create();
  if (!clockResult.ok) return clockResult;
  const randomResult = SeededRandom.create(scenario.seed);
  if (!randomResult.ok) return randomResult;
  const clock = clockResult.value;
  const random = randomResult.value;
  const scenarioContext = createReplayScenarioContext(scenario);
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
          normalizedOptions.value.unavailableResultIds.includes(event.resultId)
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
      scenario: scenarioContext,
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
    let validatedDispatch: ScenarioRunnerResult<ReplayTargetResult>;
    try {
      validatedDispatch = validateReplayTargetResult(dispatched);
    } catch (cause: unknown) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["a complete typed replay target result"],
        ["replay target result could not be read safely"],
        "return a plain published replay result without accessors or proxy traps",
        null,
        { operation: "scenario.replay", cause: redactedCauseMetadata(cause) },
      );
    }
    if (!validatedDispatch.ok) return validatedDispatch;
    status = mergeEventStatus(status, validatedDispatch.value.status);
    const appendedEvidence = appendEvidenceObservations(
      evidenceObservations,
      validatedDispatch.value.evidence,
      normalizedOptions.value.privacyMode,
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
  const evidence: EvidenceArtifact[] = [];
  for (const evidenceClass of EVIDENCE_CLASSES) {
    const artifact = createEvidenceArtifact(
      evidenceClass,
      evidenceObservations,
      normalizedOptions.value,
    );
    if (!artifact.ok) return artifact;
    evidence.push(artifact.value);
  }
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
  options: NormalizedReplayOptions,
): ScenarioRunnerResult<EvidenceArtifact> {
  const unavailable = options.unavailableClasses?.includes(evidenceClass) ?? false;
  const unsupported = options.unsupportedClasses?.includes(evidenceClass) ?? false;
  const requestedStatus = unavailable ? "unavailable" : unsupported ? "unsupported" : "emitted";
  const classObservations = observations.filter(
    (observation) => observation.class === evidenceClass,
  );
  if (requestedStatus !== "emitted" || classObservations.length === 0) {
    const status = requestedStatus === "emitted" ? "unavailable" : requestedStatus;
    return scenarioSuccess(
      Object.freeze({ class: evidenceClass, status, hash: null, payload: null }),
    );
  }
  const payload: JsonObject = {
    authority: EVIDENCE_AUTHORITIES[evidenceClass],
    class: evidenceClass,
    observations: classObservations.map((observation) => observation.payload),
  };
  const canonicalPayload = normalizeJsonValue(payload);
  if (!canonicalPayload.ok || !isJsonObject(canonicalPayload.value)) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a canonical replay evidence payload"],
      ["replay evidence could not be canonicalized"],
      "return bounded JSON evidence values from the replay target",
      canonicalPayload.ok ? null : canonicalPayload.error.code,
      { operation: "scenario.replay" },
    );
  }
  return scenarioSuccess(
    Object.freeze({
      class: evidenceClass,
      status: "emitted",
      hash: hashJson(canonicalPayload.value),
      payload: canonicalPayload.value,
    }),
  );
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
  privacyMode: PrivacyMode,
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
    target.push({
      class: candidate.class,
      payload: redactJsonValue(normalized.value, privacyMode),
    });
  }
  return scenarioSuccess(null);
}

function validateReplayTargetResult(value: unknown): ScenarioRunnerResult<ReplayTargetResult> {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return malformedReplayTargetResult("missing typed result discriminant");
  }
  if (!value.ok) {
    return scenarioFailure(
      "SYTUI_SCENARIO_UNAVAILABLE",
      "unavailable",
      ["a replay target success result"],
      ["replay target reported a failure"],
      "repair the replay target and rerun the deterministic scenario",
      null,
      { operation: "scenario.replay" },
    );
  }
  if (!isRecord(value.value)) return malformedReplayTargetResult("missing typed result value");

  const status = value.value.status;
  if (status !== undefined && !isReplayEventStatus(status)) {
    return malformedReplayTargetResult("unknown replay event status");
  }
  const evidence = value.value.evidence;
  if (evidence !== undefined && !Array.isArray(evidence)) {
    return malformedReplayTargetResult("evidence is not an array");
  }
  const normalizedEvidence = normalizeReplayEvidence(evidence);
  if (!normalizedEvidence.ok) return normalizedEvidence;
  const normalized: {
    status?: ReplayEventStatus;
    evidence?: readonly ReplayEvidenceObservation[];
  } = {};
  if (status !== undefined) normalized.status = status;
  if (normalizedEvidence.value !== undefined) normalized.evidence = normalizedEvidence.value;
  return scenarioSuccess(Object.freeze(normalized));
}

function normalizeReplayEvidence(
  value: unknown,
): ScenarioRunnerResult<readonly ReplayEvidenceObservation[] | undefined> {
  if (value === undefined) return scenarioSuccess(undefined);
  if (!Array.isArray(value)) return malformedReplayTargetResult("evidence is not an array");
  if (value.length > MAX_EVIDENCE_OBSERVATIONS) {
    return malformedReplayTargetResult("evidence exceeds the bounded observation count");
  }
  const normalized: ReplayEvidenceObservation[] = [];
  for (const item of value) {
    if (!isRecord(item) || !isEvidenceClass(item.class) || !("payload" in item)) {
      return malformedReplayTargetResult("malformed evidence observation");
    }
    const payload = normalizeJsonValue(item.payload);
    if (!payload.ok) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["JSON-compatible evidence payload"],
        ["non-JSON evidence payload"],
        "return a bounded JSON evidence payload from the replay target",
        payload.error.code,
        { operation: "scenario.replay" },
      );
    }
    normalized.push({ class: item.class, payload: payload.value });
  }
  return scenarioSuccess(Object.freeze(normalized));
}

function malformedReplayTargetResult(received: string): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_SCENARIO_INVALID",
    "invalid-input",
    ["a complete typed replay target result"],
    [received],
    "return { ok: true, value } or { ok: false, error } with the published fields",
    null,
    { operation: "scenario.replay" },
  );
}

function isReplayEventStatus(value: unknown): value is ReplayEventStatus {
  return (
    value === "accepted" || value === "cancelled" || value === "failed" || value === "unavailable"
  );
}

function isEvidenceClass(value: unknown): value is EvidenceClass {
  return typeof value === "string" && EVIDENCE_CLASSES.some((candidate) => candidate === value);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface NormalizedReplayOptions {
  readonly target: ReplayTarget;
  readonly unavailableClasses: readonly EvidenceClass[];
  readonly unsupportedClasses: readonly EvidenceClass[];
  readonly unavailableResultIds: readonly string[];
  readonly privacyMode: PrivacyMode;
}

function normalizeReplayOptions(
  options: ReplayOptions,
): ScenarioRunnerResult<NormalizedReplayOptions> {
  try {
    const requestedPrivacyMode = options.privacyMode;
    if (requestedPrivacyMode !== undefined && !isPrivacyMode(requestedPrivacyMode)) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["privacyMode redacted or full"],
        ["unknown privacy mode"],
        "choose redacted by default or explicitly request full for a local controlled diagnostic",
        null,
        { operation: "scenario.replay" },
      );
    }
    const unavailableClasses = normalizeEvidenceClassList(options.unavailableClasses);
    const unsupportedClasses = normalizeEvidenceClassList(options.unsupportedClasses);
    const unavailableResultIds = normalizeIdentifierList(options.unavailableResultIds);
    if (
      unavailableClasses === null ||
      unsupportedClasses === null ||
      unavailableResultIds === null
    ) {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["bounded replay option lists with published values"],
        ["malformed replay options"],
        "provide only bounded published replay option values",
        null,
        { operation: "scenario.replay" },
      );
    }
    return scenarioSuccess(
      Object.freeze({
        target: options.target ?? DEFAULT_REPLAY_TARGET,
        unavailableClasses,
        unsupportedClasses,
        unavailableResultIds,
        privacyMode: requestedPrivacyMode ?? "redacted",
      }),
    );
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["plain bounded replay options"],
      ["replay options could not be read safely"],
      "provide a plain replay options object without accessors or proxy traps",
      null,
      { operation: "scenario.replay", cause: redactedCauseMetadata(cause) },
    );
  }
}

function normalizeEvidenceClassList(value: unknown): readonly EvidenceClass[] | null {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > EVIDENCE_CLASSES.length) return null;
  const normalized: EvidenceClass[] = [];
  for (const entry of value) {
    if (!isEvidenceClass(entry) || normalized.includes(entry)) return null;
    normalized.push(entry);
  }
  return Object.freeze(normalized);
}

function normalizeIdentifierList(value: unknown): readonly string[] | null {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value) || value.length > MAX_EVIDENCE_OBSERVATIONS) return null;
  const normalized: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !/^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(entry)) {
      return null;
    }
    if (!normalized.includes(entry)) normalized.push(entry);
  }
  return Object.freeze(normalized);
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
