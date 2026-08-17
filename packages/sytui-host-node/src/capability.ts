import {
  isContractIdentifier,
  type CapabilityEvidenceRecord,
  type CapabilitySnapshot,
  type ContractCauseMetadata,
} from "@sytui/spec";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const DEFAULT_MAX_FEATURES = 256;
const MAX_FEATURES = 256;
const DEFAULT_MAX_EVIDENCE_PER_FEATURE = 16;
const MAX_EVIDENCE_PER_FEATURE = 64;
const SENSITIVE_DIAGNOSTIC_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;

export type CapabilityState = CapabilityEvidenceRecord["state"];
export type CapabilityRecognition = CapabilityEvidenceRecord["recognition"];
export type CapabilityModeState = "disabled" | "enabled" | "unknown";
export type CapabilityEvidenceSource =
  | "environment"
  | "identity"
  | "live-behavior"
  | "platform"
  | "probe-reply"
  | "route-observation"
  | "terminfo"
  | "user-disable"
  | "user-force";

export type CapabilityObservationOutcome = "accepted" | "quarantined";

interface CapabilityObservationBase {
  readonly feature: string;
  readonly state: CapabilityState;
  readonly route: string;
  readonly routeGeneration: string;
  readonly observedAt: string;
  readonly recognition?: CapabilityRecognition;
  readonly modeState?: CapabilityModeState;
  readonly immediatePeer?: string | null;
  readonly presentationObservation?: boolean;
}

type EpochScopedCapabilityEvidenceSource = "live-behavior" | "probe-reply";

interface EpochScopedCapabilityObservation extends CapabilityObservationBase {
  readonly epoch: string;
  readonly source: EpochScopedCapabilityEvidenceSource;
}

interface NonEpochCapabilityObservation extends CapabilityObservationBase {
  readonly epoch?: string;
  readonly source: Exclude<CapabilityEvidenceSource, EpochScopedCapabilityEvidenceSource>;
}

export type CapabilityObservation =
  | EpochScopedCapabilityObservation
  | NonEpochCapabilityObservation;

export interface CapabilityLedgerRecord {
  readonly feature: string;
  readonly state: CapabilityState;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly source: CapabilityEvidenceSource | "fallback";
  readonly observedAt: string;
  readonly recognition: CapabilityRecognition;
  readonly modeState: CapabilityModeState;
  readonly immediatePeer: string | null;
  readonly presentationObservation: boolean;
  readonly conflict: boolean;
}

export interface CapabilityObservationReceipt {
  readonly outcome: CapabilityObservationOutcome;
  readonly reason: "current" | "stale-epoch" | "stale-route";
  readonly record: CapabilityLedgerRecord;
}

export interface CapabilityLedgerSnapshot {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly records: readonly CapabilityLedgerRecord[];
  readonly capabilities: CapabilitySnapshot;
  readonly quarantinedObservations: number;
}

export interface CapabilityLedgerOptions {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch?: string;
  readonly maxFeatures?: number;
  readonly maxEvidencePerFeature?: number;
  readonly forceableFeatures?: readonly string[];
}

export type CapabilityLedgerErrorCode =
  | "SYTUI_CAPABILITY_INVALID_EVIDENCE"
  | "SYTUI_CAPABILITY_LIMIT_EXCEEDED";

export class CapabilityLedgerError extends Error {
  readonly code: CapabilityLedgerErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly causeMetadata: ContractCauseMetadata | null;

  constructor(
    code: CapabilityLedgerErrorCode,
    expected: string,
    received: string,
    remedy: string,
    causeMetadata: ContractCauseMetadata | null = null,
  ) {
    const safe = safeReceived(received);
    super(`${code}: ${safe}`);
    this.name = "CapabilityLedgerError";
    this.code = code;
    this.expected = expected;
    this.received = safe;
    this.remedy = remedy;
    this.causeMetadata = causeMetadata;
  }
}

type StoredObservation = CapabilityObservation & {
  readonly epoch: string;
  readonly recognition: CapabilityRecognition;
  readonly modeState: CapabilityModeState;
  readonly immediatePeer: string | null;
  readonly presentationObservation: boolean;
  readonly sequence: number;
};

export class CapabilityLedger {
  readonly #maxFeatures: number;
  readonly #maxEvidencePerFeature: number;
  readonly #forceableFeatures: ReadonlySet<string>;
  readonly #evidence = new Map<string, Map<string, StoredObservation>>();
  #route: string;
  #routeGeneration: string;
  #epoch: string;
  #sequence = 0;
  #quarantinedObservations = 0;

  constructor(options: CapabilityLedgerOptions) {
    this.#route = validateIdentifier(options.route, "route");
    this.#routeGeneration = validateUint64(options.routeGeneration, "route generation");
    this.#epoch = validateUint64(options.epoch ?? "0", "capability epoch");
    this.#maxFeatures = validateBoundedLimit(
      options.maxFeatures ?? DEFAULT_MAX_FEATURES,
      MAX_FEATURES,
      "feature limit",
    );
    this.#maxEvidencePerFeature = validateBoundedLimit(
      options.maxEvidencePerFeature ?? DEFAULT_MAX_EVIDENCE_PER_FEATURE,
      MAX_EVIDENCE_PER_FEATURE,
      "evidence-per-feature limit",
    );
    const forceableFeatures = options.forceableFeatures ?? [];
    if (forceableFeatures.length > this.#maxFeatures) {
      throw new CapabilityLedgerError(
        "SYTUI_CAPABILITY_LIMIT_EXCEEDED",
        `at most ${this.#maxFeatures} forceable features`,
        `${forceableFeatures.length} forceable features`,
        "reduce the bounded optional feature set",
      );
    }
    this.#forceableFeatures = new Set<string>(
      forceableFeatures.map((feature) => validateIdentifier(feature, "forceable feature")),
    );
  }

  get snapshot(): CapabilityLedgerSnapshot {
    const records = sortedStrings(this.#evidence.keys()).map((feature) => this.resolve(feature));
    const evidence: CapabilityEvidenceRecord[] = records.map((record) =>
      Object.freeze({
        feature: record.feature,
        state: record.state,
        source: contractSource(record.source),
        routeGeneration: record.routeGeneration,
        recognition: record.recognition,
        conflict: record.conflict,
      }),
    );
    return Object.freeze({
      route: this.#route,
      routeGeneration: this.#routeGeneration,
      epoch: this.#epoch,
      records: Object.freeze(records),
      capabilities: Object.freeze({
        routeGeneration: this.#routeGeneration,
        evidence: Object.freeze(evidence),
      }),
      quarantinedObservations: this.#quarantinedObservations,
    });
  }

  beginRoute(route: string, routeGeneration: string, epoch = "0"): CapabilityLedgerSnapshot {
    const nextRoute = validateIdentifier(route, "route");
    const nextRouteGeneration = validateUint64(routeGeneration, "route generation");
    const nextEpoch = validateUint64(epoch, "capability epoch");
    this.#route = nextRoute;
    this.#routeGeneration = nextRouteGeneration;
    this.#epoch = nextEpoch;
    this.#evidence.clear();
    return this.snapshot;
  }

  beginEpoch(epoch: string): CapabilityLedgerSnapshot {
    const nextEpoch = validateUint64(epoch, "capability epoch");
    if (nextEpoch === this.#epoch) return this.snapshot;
    this.#epoch = nextEpoch;
    for (const [feature, evidence] of this.#evidence) {
      for (const [key, observation] of evidence) {
        if (requiresCurrentEpoch(observation.source)) evidence.delete(key);
      }
      if (evidence.size === 0) this.#evidence.delete(feature);
    }
    return this.snapshot;
  }

  observe(observation: CapabilityObservation): CapabilityObservationReceipt {
    const normalized = this.normalize(observation);
    if (normalized.route !== this.#route || normalized.routeGeneration !== this.#routeGeneration) {
      this.#quarantinedObservations += 1;
      return Object.freeze({
        outcome: "quarantined",
        reason: "stale-route",
        record: this.resolve(normalized.feature),
      });
    }
    if (requiresCurrentEpoch(normalized.source) && normalized.epoch !== this.#epoch) {
      this.#quarantinedObservations += 1;
      return Object.freeze({
        outcome: "quarantined",
        reason: "stale-epoch",
        record: this.resolve(normalized.feature),
      });
    }
    let evidence = this.#evidence.get(normalized.feature);
    if (evidence === undefined) {
      if (this.#evidence.size >= this.#maxFeatures) {
        throw new CapabilityLedgerError(
          "SYTUI_CAPABILITY_LIMIT_EXCEEDED",
          `at most ${this.#maxFeatures} capability features`,
          "feature capacity",
          "remove stale feature evidence before recording another feature",
        );
      }
      evidence = new Map<string, StoredObservation>();
      this.#evidence.set(normalized.feature, evidence);
    }
    const key = evidenceKey(normalized);
    if (!evidence.has(key) && evidence.size >= this.#maxEvidencePerFeature) {
      throw new CapabilityLedgerError(
        "SYTUI_CAPABILITY_LIMIT_EXCEEDED",
        `at most ${this.#maxEvidencePerFeature} evidence records per feature`,
        `${evidence.size + 1} evidence records for ${normalized.feature}`,
        "retry with an existing evidence source or begin a fresh route",
      );
    }
    evidence.set(key, normalized);
    return Object.freeze({
      outcome: "accepted",
      reason: "current",
      record: this.resolve(normalized.feature),
    });
  }

  get(feature: string): CapabilityLedgerRecord {
    return this.resolve(validateIdentifier(feature, "feature"));
  }

  private normalize(observation: CapabilityObservation): StoredObservation {
    const feature = validateIdentifier(observation.feature, "feature");
    const route = validateIdentifier(observation.route, "route");
    const routeGeneration = validateUint64(observation.routeGeneration, "route generation");
    const source = validateEvidenceSource(observation.source);
    const epoch = requiresCurrentEpoch(source)
      ? validateRequiredEpoch(observation.epoch)
      : validateUint64(observation.epoch ?? this.#epoch, "capability epoch");
    const observedAt = validateUint64(observation.observedAt, "observation timestamp");
    const state = validateState(observation.state);
    const recognition = observation.recognition ?? defaultRecognition(state);
    const modeState = observation.modeState ?? "unknown";
    const immediatePeer =
      observation.immediatePeer === undefined || observation.immediatePeer === null
        ? null
        : validateIdentifier(observation.immediatePeer, "immediate peer");
    const presentationObservation = observation.presentationObservation ?? false;
    validateRecognition(recognition);
    validateModeState(modeState);
    if (typeof presentationObservation !== "boolean") {
      throw invalidEvidence(
        "a boolean presentation observation",
        "invalid presentation observation",
        "record whether end-to-end presentation was observed",
      );
    }
    if (source === "user-disable" && state !== "disabled") {
      throw invalidEvidence("user-disable evidence", state, "record disabled state");
    }
    if (source === "user-force") {
      if (state !== "observed") {
        throw invalidEvidence("user-force evidence", state, "record observed state");
      }
      if (!this.#forceableFeatures.has(feature)) {
        throw invalidEvidence(
          "a bounded forceable optional feature",
          feature,
          "declare the feature as forceable before accepting user-force evidence",
        );
      }
    }
    this.#sequence += 1;
    return Object.freeze({
      ...observation,
      feature,
      state,
      route,
      routeGeneration,
      epoch,
      observedAt,
      source,
      recognition,
      modeState,
      immediatePeer,
      presentationObservation,
      sequence: this.#sequence,
    });
  }

  private resolve(feature: string): CapabilityLedgerRecord {
    const evidence = this.#evidence.get(feature);
    if (evidence === undefined || evidence.size === 0) {
      return fallbackRecord(feature, this.#route, this.#routeGeneration, this.#epoch);
    }
    const ranked = [...evidence.values()]
      .map((observation) => Object.freeze({ observation, rank: evidenceRank(observation) }))
      .filter((candidate) => candidate.rank > 0);
    if (ranked.length === 0) {
      const diagnostic = latest([...evidence.values()]);
      return Object.freeze({
        ...fallbackRecord(feature, this.#route, this.#routeGeneration, this.#epoch),
        source: diagnostic?.source ?? "fallback",
        observedAt: diagnostic?.observedAt ?? "0",
        immediatePeer: diagnostic?.immediatePeer ?? null,
      });
    }
    const topRank = Math.max(...ranked.map((candidate) => candidate.rank));
    const selectedTier = ranked.filter((candidate) => candidate.rank === topRank);
    const selected = latest(selectedTier.map((candidate) => candidate.observation));
    if (selected === undefined) {
      return fallbackRecord(feature, this.#route, this.#routeGeneration, this.#epoch);
    }
    const tierStates = new Set<CapabilityState>(
      selectedTier.map((candidate) => candidate.observation.state),
    );
    const conflict = tierStates.size > 1;
    return Object.freeze({
      feature,
      state: conflict ? "unknown" : selected.state,
      route: this.#route,
      routeGeneration: this.#routeGeneration,
      epoch: this.#epoch,
      source: selected.source,
      observedAt: selected.observedAt,
      recognition: conflict ? "unknown" : selected.recognition,
      modeState: conflict ? "unknown" : selected.modeState,
      immediatePeer: selected.immediatePeer,
      presentationObservation: selected.presentationObservation,
      conflict,
    });
  }
}

function evidenceRank(observation: StoredObservation): number {
  switch (observation.source) {
    case "user-disable":
      return 700;
    case "route-observation":
      return observation.presentationObservation ? 600 : 0;
    case "live-behavior":
    case "probe-reply":
      return 500;
    case "user-force":
      return 450;
    case "platform":
    case "terminfo":
      return 400;
    case "environment":
      return 300;
    case "identity":
      return 0;
  }
}

function contractSource(
  source: CapabilityLedgerRecord["source"],
): CapabilityEvidenceRecord["source"] {
  switch (source) {
    case "user-disable":
    case "user-force":
      return "user";
    case "route-observation":
      return "route-observation";
    case "live-behavior":
    case "probe-reply":
      return "probe";
    case "platform":
    case "terminfo":
      return "configuration";
    case "environment":
    case "identity":
    case "fallback":
      return "environment";
  }
}

function requiresCurrentEpoch(source: CapabilityEvidenceSource): boolean {
  return source === "live-behavior" || source === "probe-reply";
}

function evidenceKey(observation: StoredObservation): string {
  return JSON.stringify([observation.source, observation.immediatePeer]);
}

function validateEvidenceSource(value: string): CapabilityEvidenceSource {
  switch (value) {
    case "environment":
    case "identity":
    case "live-behavior":
    case "platform":
    case "probe-reply":
    case "route-observation":
    case "terminfo":
    case "user-disable":
    case "user-force":
      return value;
    default:
      throw invalidEvidence(
        "a known capability evidence source",
        value,
        "use a declared evidence source",
      );
  }
}

function validateState(value: string): CapabilityState {
  switch (value) {
    case "disabled":
    case "observed":
    case "unknown":
    case "unsupported":
      return value;
    default:
      throw invalidEvidence("a known capability state", value, "use a declared capability state");
  }
}

function validateRecognition(value: string): asserts value is CapabilityRecognition {
  if (value === "confirmed" || value === "unknown") return;
  throw invalidEvidence("a known capability recognition", value, "use confirmed or unknown");
}

function validateModeState(value: string): asserts value is CapabilityModeState {
  if (value === "disabled" || value === "enabled" || value === "unknown") return;
  throw invalidEvidence(
    "a known capability mode state",
    value,
    "use disabled, enabled, or unknown",
  );
}

function defaultRecognition(state: CapabilityState): CapabilityRecognition {
  return state === "unknown" ? "unknown" : "confirmed";
}

function latest(observations: readonly StoredObservation[]): StoredObservation | undefined {
  let selected: StoredObservation | undefined;
  for (const observation of observations) {
    if (selected === undefined || observation.sequence > selected.sequence) selected = observation;
  }
  return selected;
}

function sortedStrings(values: Iterable<string>): readonly string[] {
  const sorted: string[] = [];
  for (const value of values) {
    const insertion = sorted.findIndex((candidate) => value < candidate);
    if (insertion < 0) sorted.push(value);
    else sorted.splice(insertion, 0, value);
  }
  return sorted;
}

function fallbackRecord(
  feature: string,
  route: string,
  routeGeneration: string,
  epoch: string,
): CapabilityLedgerRecord {
  return Object.freeze({
    feature,
    state: "unknown",
    route,
    routeGeneration,
    epoch,
    source: "fallback",
    observedAt: "0",
    recognition: "unknown",
    modeState: "unknown",
    immediatePeer: null,
    presentationObservation: false,
    conflict: false,
  });
}

function validateIdentifier(value: string, label: string): string {
  if (isContractIdentifier(value)) return value;
  throw invalidEvidence(
    `a bounded ${label} identifier`,
    typeof value === "string" ? value : "invalid value",
    `provide a valid ${label} identifier`,
  );
}

function validateRequiredEpoch(value: string | undefined): string {
  if (value === undefined) {
    throw invalidEvidence(
      "an explicit current capability epoch",
      "missing capability epoch",
      "include the observed epoch for live or probe evidence",
    );
  }
  return validateUint64(value, "capability epoch");
}

function validateUint64(value: string, label: string): string {
  if (/^(0|[1-9]\d{0,19})$/u.test(value) && BigInt(value) <= UINT64_MAX) return value;
  throw invalidEvidence(
    `a canonical unsigned 64-bit ${label}`,
    typeof value === "string" ? value : "invalid value",
    `provide ${label} as canonical decimal text`,
  );
}

function validateBoundedLimit(value: number, maximum: number, label: string): number {
  if (Number.isSafeInteger(value) && value > 0 && value <= maximum) return value;
  throw new CapabilityLedgerError(
    "SYTUI_CAPABILITY_LIMIT_EXCEEDED",
    `a positive ${label} no greater than ${maximum}`,
    `${value}`,
    `configure a positive bounded ${label}`,
  );
}

function invalidEvidence(
  expected: string,
  received: string,
  remedy: string,
): CapabilityLedgerError {
  return new CapabilityLedgerError("SYTUI_CAPABILITY_INVALID_EVIDENCE", expected, received, remedy);
}

function safeReceived(value: string): string {
  if (containsControl(value)) return "control-containing value";
  if (SENSITIVE_DIAGNOSTIC_PATTERN.test(value)) return "<redacted>";
  return /^[A-Za-z0-9@._:+/-]{1,128}$/u.test(value) ? value : `<string:${value.length}>`;
}

function containsControl(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) return true;
    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
  }
  return false;
}
