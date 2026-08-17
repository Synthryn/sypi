import {
  canonicalizeContractValue,
  normalizeJsonValue,
  parseJsonStrict,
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
  type ReplayOptions,
  type ReplayOutcome,
  type ReplayResult,
  type ScenarioRunnerResult,
} from "./types.ts";

const UINT64_MASK = (1n << 64n) - 1n;
const RANDOM_FALLBACK_SEED = 0x9e3779b97f4a7c15n;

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

  return scenarioSuccess(
    Object.freeze({
      value: validated.value,
      canonicalJson: canonical.value.canonicalJson,
      scenarioHash: canonical.value.sha256,
    }),
  );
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
  const loaded = isLoadedScenario(input) ? scenarioSuccess(input) : loadScenario(input);
  if (!loaded.ok) return loaded;

  const scenario = loaded.value.value;
  const clock = new VirtualClock();
  const random = new SeededRandom(scenario.seed);
  let lastSequence = -1n;
  let routeGeneration = BigInt(scenario.routeEvidence.routeGeneration);
  let viewport = scenario.initialViewport;
  let sawFailure = false;
  let sawDesynchronization = false;
  let sawUnavailable = false;
  let closeReason: "cancelled" | "failure" | "normal" | null = null;
  const eventRecords: ReplayEventRecord[] = [];
  const traceRecords: JsonObject[] = [];
  const unavailableResultIds = new Set(options.unavailableResultIds ?? []);

  for (const event of scenario.events) {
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
        break;
      case "external-result":
        if (event.outcome === "unavailable" || unavailableResultIds.has(event.resultId)) {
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
    const record: ReplayEventRecord = Object.freeze({
      sequence: event.sequence,
      virtualTimeMicros: event.virtualTimeMicros,
      kind: event.kind,
      status,
      randomSample,
    });
    eventRecords.push(record);
    traceRecords.push({
      kind: event.kind,
      sequence: event.sequence,
      status,
      virtualTimeMicros: event.virtualTimeMicros,
      randomSample,
    });
  }

  const outcome = resolveOutcome(sawFailure, sawDesynchronization, sawUnavailable, closeReason);
  const runtime: JsonObject = {
    closeReason,
    eventCount: eventRecords.length,
    finalRouteGeneration: routeGeneration.toString(),
    finalVirtualTimeMicros: clock.nowMicros,
    outcome,
    scenarioHash: loaded.value.scenarioHash,
    scenarioId: scenario.scenarioId,
    seed: scenario.seed,
    trace: traceRecords,
    viewport: { columns: viewport.columns, rows: viewport.rows },
  };
  const evidence = EVIDENCE_CLASSES.map((evidenceClass) =>
    createEvidenceArtifact(evidenceClass, runtime, options),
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
  runtime: JsonObject,
  options: ReplayOptions,
): EvidenceArtifact {
  const unavailable = options.unavailableClasses?.includes(evidenceClass) ?? false;
  const unsupported = options.unsupportedClasses?.includes(evidenceClass) ?? false;
  const status = unavailable ? "unavailable" : unsupported ? "unsupported" : "emitted";
  if (status !== "emitted") {
    return Object.freeze({ class: evidenceClass, status, hash: null, payload: null });
  }
  const payload: JsonObject = {
    class: evidenceClass,
    source: "virtual-scenario-runner",
    runtime,
  };
  return Object.freeze({
    class: evidenceClass,
    status,
    hash: hashJson(payload),
    payload: Object.freeze(payload),
  });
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

function isLoadedScenario(value: unknown): value is LoadedScenario {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    "canonicalJson" in value &&
    "scenarioHash" in value
  );
}

export function scenarioEventJson(event: ScenarioEvent): JsonObject {
  return {
    kind: event.kind,
    sequence: event.sequence,
    virtualTimeMicros: event.virtualTimeMicros,
  };
}
