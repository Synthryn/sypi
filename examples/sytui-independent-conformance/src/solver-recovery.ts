import {
  asArray,
  asObject,
  numberValue,
  required,
  sha256Canonical,
  stringValue,
  type JsonObject,
  type JsonValue,
} from "./json.js";
import { IDENTIFIER, RECOVERY_OUTCOMES, asEnvelope, decimalId } from "./solver-utils.js";
import type { RecoveryReport, RecoveryResult } from "./solver-types.js";

export function solveRecoveryCorpus(fixture: JsonValue): RecoveryReport {
  const root = asEnvelope(fixture, "recovery fixture", "recovery-traces");
  const scenarios = asArray(
    required(root, "scenarios", "recovery fixture"),
    "recovery scenarios",
  ).map((entry, index) => solveRecoveryScenario(entry, index));
  return {
    scenarios,
    fixtureIdentity: sha256Canonical(fixture),
  };
}

function solveRecoveryScenario(entry: JsonValue, index: number): RecoveryResult {
  const scenario = asObject(entry, `recovery scenario ${index}`);
  const id = stringValue(
    required(scenario, "scenarioId", `recovery scenario ${index}`),
    "scenario ID",
  );
  validateRecoverySpec(scenario, id);
  const expectedOutcome = stringValue(
    required(scenario, "expectedOutcome", `recovery scenario ${id}`),
    "expected recovery outcome",
  );
  if (!RECOVERY_OUTCOMES.has(expectedOutcome)) throw new Error("SYTUI_RECOVERY_OUTCOME_INVALID");
  const events = asArray(
    required(scenario, "events", `recovery scenario ${id}`),
    `recovery events ${id}`,
  );
  const replay = replayRecoveryEvents(events, id);
  const actualOutcome = recoveryOutcome(replay.state);
  const status: RecoveryResult["status"] = actualOutcome === expectedOutcome ? "agreed" : "refused";
  return {
    id,
    status,
    expectedOutcome,
    actualOutcome,
    state: replay.state,
    parity: replay.parity,
    reason: status === "agreed" ? null : "recovery outcome differs",
  };
}

function validateRecoverySpec(scenario: JsonObject, id: string): void {
  const spec = asObject(required(scenario, "spec", `recovery scenario ${id}`), "recovery spec");
  if (
    stringValue(required(spec, "contractId", "recovery spec"), "recovery contract") !== "scenarios"
  ) {
    throw new Error("SYTUI_RECOVERY_CONTRACT_UNSUPPORTED");
  }
  if (stringValue(required(spec, "revision", "recovery spec"), "recovery revision") !== "0.2") {
    throw new Error("SYTUI_CONTRACT_REVISION_UNSUPPORTED");
  }
}

interface RecoveryReplay {
  readonly state: JsonObject;
  readonly parity: RecoveryResult["parity"];
}

function replayRecoveryEvents(events: readonly JsonValue[], id: string): RecoveryReplay {
  let state = initialRecoveryState();
  const commandRoutes = new Map<string, Set<string>>();
  let lastSequence = -1n;
  for (const [eventIndex, eventEntry] of events.entries()) {
    const event = asObject(eventEntry, `recovery event ${id}/${eventIndex}`);
    const sequence = BigInt(
      decimalId(required(event, "sequence", "recovery event"), "event sequence"),
    );
    if (sequence <= lastSequence) throw new Error("SYTUI_RECOVERY_SEQUENCE_ORDER");
    lastSequence = sequence;
    decimalId(required(event, "virtualTimeMicros", "recovery event"), "event virtual time");
    const kind = stringValue(required(event, "kind", "recovery event"), "event kind");
    state = applyRecoveryEvent(event, kind, state, commandRoutes);
  }
  return {
    state,
    parity: recoveryParity(commandRoutes),
  };
}

function initialRecoveryState(): JsonObject {
  return {
    baselineValid: true,
    phase: "active",
    recoveryState: "none",
    routeGeneration: "1",
    commandCount: 0,
    lastCommand: null,
  };
}

function applyRecoveryEvent(
  event: JsonObject,
  kind: string,
  state: JsonObject,
  commandRoutes: Map<string, Set<string>>,
): JsonObject {
  switch (kind) {
    case "input":
      return applyInputEvent(event, state, commandRoutes);
    case "resize":
      return applyResizeEvent(event, state);
    case "fault":
      return applyFaultEvent(event, state);
    case "close":
      return applyCloseEvent(event, state);
    case "output-capacity":
      validateOutputCapacity(event);
      return state;
    case "external-result":
      validateExternalResult(event);
      return state;
    default:
      throw new Error(`SYTUI_RECOVERY_EVENT_UNSUPPORTED:${kind}`);
  }
}

function applyInputEvent(
  event: JsonObject,
  state: JsonObject,
  commandRoutes: Map<string, Set<string>>,
): JsonObject {
  const inputId = stringValue(required(event, "inputId", "input event"), "input ID");
  const route = stringValue(required(event, "route", "input route"), "input route");
  const commandId = stringValue(required(event, "commandId", "input command"), "input command");
  if (!IDENTIFIER.test(inputId) || !IDENTIFIER.test(commandId)) {
    throw new Error("SYTUI_INPUT_IDENTIFIER_INVALID");
  }
  if (route !== "keyboard" && route !== "pointer") throw new Error("SYTUI_INPUT_ROUTE_INVALID");
  const routes = commandRoutes.get(commandId) ?? new Set<string>();
  routes.add(route);
  commandRoutes.set(commandId, routes);
  return {
    ...state,
    commandCount: numberValue(state.commandCount, "command count") + 1,
    lastCommand: commandId,
  };
}

function applyResizeEvent(event: JsonObject, state: JsonObject): JsonObject {
  const columns = numberValue(required(event, "columns", "resize columns"), "resize columns");
  const rows = numberValue(required(event, "rows", "resize rows"), "resize rows");
  const routeGeneration = decimalId(
    required(event, "routeGeneration", "resize route generation"),
    "route generation",
  );
  if (columns < 0 || rows < 0) throw new Error("SYTUI_RESIZE_DIMENSION_INVALID");
  return {
    ...state,
    baselineValid: false,
    recoveryState: "full-frame-required",
    routeGeneration,
  };
}

function applyFaultEvent(event: JsonObject, state: JsonObject): JsonObject {
  const faultId = stringValue(required(event, "faultId", "fault event"), "fault ID");
  const boundary = stringValue(required(event, "boundary", "fault boundary"), "fault boundary");
  const atOffset = required(event, "atOffset", "fault offset");
  if (!IDENTIFIER.test(faultId) || !IDENTIFIER.test(boundary)) {
    throw new Error("SYTUI_FAULT_IDENTIFIER_INVALID");
  }
  if (atOffset !== null) numberValue(atOffset, "fault offset");
  return {
    ...state,
    baselineValid: false,
    phase: "desynchronized",
    recoveryState: "full-frame-required",
  };
}

function applyCloseEvent(event: JsonObject, state: JsonObject): JsonObject {
  const reason = stringValue(required(event, "reason", "close reason"), "close reason");
  if (reason !== "cancelled" && reason !== "failure" && reason !== "normal") {
    throw new Error("SYTUI_CLOSE_REASON_INVALID");
  }
  return {
    ...state,
    phase: reason === "failure" ? "failed" : "closed",
    recoveryState: reason === "failure" ? "full-frame-required" : state.recoveryState,
  };
}

function validateOutputCapacity(event: JsonObject): void {
  const bytes = numberValue(required(event, "bytes", "output capacity"), "output bytes");
  if (bytes < 0) throw new Error("SYTUI_OUTPUT_CAPACITY_INVALID");
}

function validateExternalResult(event: JsonObject): void {
  const resultId = stringValue(required(event, "resultId", "external result"), "result ID");
  const outcome = stringValue(required(event, "outcome", "external result"), "result outcome");
  if (!IDENTIFIER.test(resultId)) throw new Error("SYTUI_RESULT_IDENTIFIER_INVALID");
  if (!new Set(["cancelled", "completed", "failed", "unavailable"]).has(outcome)) {
    throw new Error("SYTUI_RESULT_OUTCOME_INVALID");
  }
}

function recoveryParity(
  commandRoutes: ReadonlyMap<string, ReadonlySet<string>>,
): RecoveryResult["parity"] {
  const hasPairedCommand =
    commandRoutes.size > 0 && [...commandRoutes.values()].every((routes) => routes.size === 2);
  return hasPairedCommand ? "paired-command" : "not-applicable";
}

function recoveryOutcome(state: JsonObject): string {
  const phase = stringValue(state.phase, "recovery phase");
  if (phase === "desynchronized") return "desynchronized";
  if (phase === "failed") return "failed";
  if (phase === "closed") return "closed";
  return "completed";
}
