import type {
  CapabilityEvidence,
  CapabilitySnapshot,
  JsonObject,
  RouteEvidence,
  RouteHop,
  Scenario,
  ScenarioEvent,
} from "@sytui/spec";

const UINT64_PATTERN = /^(0|[1-9][0-9]{0,19})$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

export function isScenario(value: unknown): value is Scenario {
  if (!isObject(value)) return false;
  const spec = value.spec;
  const viewport = value.initialViewport;
  return (
    isObject(spec) &&
    spec.contractId === "scenarios" &&
    spec.revision === "0.2" &&
    isIdentifier(value.scenarioId) &&
    isSha256(value.contractHash) &&
    isUint64(value.seed) &&
    isViewport(viewport) &&
    isSha256(value.unicodeProfileHash) &&
    isSha256(value.themeHash) &&
    isRouteEvidence(value.routeEvidence) &&
    isCapabilitySnapshot(value.capabilitySnapshot) &&
    Array.isArray(value.events) &&
    value.events.every(isScenarioEvent) &&
    isScenarioOutcome(value.expectedOutcome)
  );
}

function isScenarioEvent(value: unknown): value is ScenarioEvent {
  if (!isObject(value) || !isUint64(value.sequence) || !isUint64(value.virtualTimeMicros)) {
    return false;
  }
  if (typeof value.kind !== "string") return false;
  switch (value.kind) {
    case "input":
      return (
        isIdentifier(value.inputId) &&
        (value.route === "keyboard" || value.route === "pointer") &&
        isIdentifier(value.commandId)
      );
    case "resize":
      return (
        isSafeInteger(value.columns) &&
        value.columns >= 0 &&
        value.columns <= 1_000_000 &&
        isSafeInteger(value.rows) &&
        value.rows >= 0 &&
        value.rows <= 1_000_000 &&
        isUint64(value.routeGeneration)
      );
    case "output-capacity":
      return isSafeInteger(value.bytes) && value.bytes >= 0;
    case "external-result":
      return (
        isIdentifier(value.resultId) &&
        (value.outcome === "cancelled" ||
          value.outcome === "completed" ||
          value.outcome === "failed" ||
          value.outcome === "unavailable")
      );
    case "fault":
      return (
        isIdentifier(value.faultId) &&
        isIdentifier(value.boundary) &&
        (value.atOffset === null || (isSafeInteger(value.atOffset) && value.atOffset >= 0))
      );
    case "close":
      return (
        value.reason === "cancelled" || value.reason === "failure" || value.reason === "normal"
      );
    default:
      return false;
  }
}

function isRouteEvidence(value: unknown): value is RouteEvidence {
  if (!isObject(value)) return false;
  return (
    isIdentifier(value.routeId) &&
    isUint64(value.routeGeneration) &&
    isUint64(value.observedAt) &&
    Array.isArray(value.topology) &&
    value.topology.length > 0 &&
    value.topology.every(isRouteHop)
  );
}

function isRouteHop(value: unknown): value is RouteHop {
  if (!isObject(value) || !isIdentifier(value.name)) return false;
  const kinds = ["conpty", "screen", "ssh", "terminal", "tmux", "zellij"];
  return (
    typeof value.kind === "string" &&
    kinds.includes(value.kind) &&
    (value.version === null || typeof value.version === "string") &&
    (value.configurationHash === null || isSha256(value.configurationHash))
  );
}

function isCapabilitySnapshot(value: unknown): value is CapabilitySnapshot {
  if (!isObject(value) || !isUint64(value.routeGeneration) || !Array.isArray(value.evidence)) {
    return false;
  }
  return value.evidence.every(isCapabilityEvidence);
}

function isCapabilityEvidence(value: unknown): value is CapabilityEvidence {
  if (!isObject(value)) return false;
  const states = ["disabled", "observed", "unknown", "unsupported"];
  const sources = ["configuration", "environment", "probe", "route-observation", "user"];
  return (
    isIdentifier(value.feature) &&
    typeof value.state === "string" &&
    states.includes(value.state) &&
    typeof value.source === "string" &&
    sources.includes(value.source) &&
    isUint64(value.routeGeneration) &&
    (value.recognition === "confirmed" || value.recognition === "unknown") &&
    typeof value.conflict === "boolean"
  );
}

function isViewport(value: unknown): value is Readonly<{ columns: number; rows: number }> {
  if (!isObject(value)) return false;
  return (
    isSafeInteger(value.columns) &&
    value.columns >= 0 &&
    value.columns <= 1_000_000 &&
    isSafeInteger(value.rows) &&
    value.rows >= 0 &&
    value.rows <= 1_000_000
  );
}

function isScenarioOutcome(value: unknown): value is Scenario["expectedOutcome"] {
  return (
    value === "closed" ||
    value === "completed" ||
    value === "desynchronized" ||
    value === "failed" ||
    value === "unavailable"
  );
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && IDENTIFIER_PATTERN.test(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_PATTERN.test(value);
}

function isUint64(value: unknown): value is string {
  return typeof value === "string" && UINT64_PATTERN.test(value);
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}
