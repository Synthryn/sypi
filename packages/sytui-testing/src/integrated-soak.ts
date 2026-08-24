import { createPublicKey, verify } from "node:crypto";

import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

export const INTEGRATED_SOAK_SCHEMA_VERSION = 1 as const;
export const INTEGRATED_SOAK_REVISION = "0.1" as const;

export const INTEGRATED_SOAK_WORKLOADS = Object.freeze([
  "packed-create-app",
  "packed-run-app",
  "streaming-virtualized",
  "content-editor",
] as const);

export const INTEGRATED_SOAK_COVERAGE = Object.freeze([
  "packed-createApp",
  "packed-runApp",
  "raw-pointer-bytes",
  "resize-events",
  "event-queue",
  "serialized-writes",
  "markdown",
  "diff",
  "editor",
  "streaming",
  "virtualized",
  "teardown",
  "recovery",
] as const);

export type IntegratedSoakWorkload = (typeof INTEGRATED_SOAK_WORKLOADS)[number];
export type IntegratedSoakCoverage = (typeof INTEGRATED_SOAK_COVERAGE)[number];

export interface IntegratedSoakBudgets {
  readonly maxBytes: number;
  readonly maxEvents: number;
  readonly maxWrites: number;
  readonly maxRetainedItems: number;
  readonly maxQueuePeak: number;
  readonly maxLatencyMicros: number;
  readonly maxHeapUsedBytes: number;
  readonly maxRssBytes: number;
}

export const INTEGRATED_SOAK_BUDGETS: Readonly<IntegratedSoakBudgets> = Object.freeze({
  maxBytes: 64 * 1024 * 1024,
  maxEvents: 65_536,
  maxWrites: 65_536,
  maxRetainedItems: 512,
  maxQueuePeak: 256,
  maxLatencyMicros: 8_000_000,
  maxHeapUsedBytes: 512 * 1024 * 1024,
  maxRssBytes: 1_024 * 1024 * 1024,
});

export interface IntegratedSoakRoute {
  readonly routeId: string;
  readonly routeHash: string;
}

export interface IntegratedSoakProvenance {
  readonly artifactHash: string;
  readonly packageHash: string;
  readonly sourcePaths: readonly string[];
  readonly route: IntegratedSoakRoute;
  readonly runtime: string;
  readonly apiSurface: "packed-public-api";
  readonly independentAttestation: "required-external";
  readonly limitations: readonly string[];
}

export interface IntegratedSoakExecution {
  readonly workloadId: IntegratedSoakWorkload;
  readonly coverage: readonly IntegratedSoakCoverage[];
  readonly inputBytes: number;
  readonly events: number;
  readonly writes: number;
  readonly operations: number;
  readonly retainedItems: number;
  readonly queuePeak: number;
  readonly heapUsedBytes: number;
  readonly rssBytes: number;
  readonly correctness: JsonValue;
}

export interface IntegratedSoakMeasurement {
  readonly workloadId: IntegratedSoakWorkload;
  readonly coverage: readonly IntegratedSoakCoverage[];
  readonly inputBytes: number;
  readonly events: number;
  readonly writes: number;
  readonly operations: number;
  readonly retainedItems: number;
  readonly queuePeak: number;
  readonly heapUsedBytes: number;
  readonly rssBytes: number;
  readonly latencyMicros: number;
  readonly correctnessHash: string;
  readonly withinBudget: boolean;
}

export type IntegratedSoakStatus = "passed" | "failed" | "blocked";

export interface IntegratedSoakReport {
  readonly schemaVersion: typeof INTEGRATED_SOAK_SCHEMA_VERSION;
  readonly benchmarkRevision: typeof INTEGRATED_SOAK_REVISION;
  readonly ticket: "R1-06-integrated";
  readonly status: IntegratedSoakStatus;
  readonly trusted: false;
  readonly provenance: IntegratedSoakProvenance;
  readonly budgets: IntegratedSoakBudgets;
  readonly measurements: readonly IntegratedSoakMeasurement[];
  readonly correctnessHash: string;
  readonly missingCoverage: readonly IntegratedSoakCoverage[];
  readonly limitations: readonly string[];
}

export interface IntegratedSoakRunner {
  run(workload: IntegratedSoakWorkload): Promise<IntegratedSoakExecution>;
}

export interface IntegratedSoakRunOptions {
  readonly runner: IntegratedSoakRunner;
  readonly provenance: IntegratedSoakProvenance;
  readonly budgets?: Partial<IntegratedSoakBudgets>;
  readonly nowMicros?: () => number;
}

export interface IntegratedSoakAttestation {
  readonly algorithm: "ed25519-sha256-report";
  readonly issuerFingerprint: typeof INTEGRATED_SOAK_TRUSTED_ISSUER_FINGERPRINT;
  readonly publicKeyDerBase64: typeof INTEGRATED_SOAK_TRUSTED_PUBLIC_KEY_DER_BASE64;
  readonly reportHash: string;
  readonly signatureBase64: string;
}

export interface IntegratedSoakReceipt {
  readonly schemaVersion: typeof INTEGRATED_SOAK_SCHEMA_VERSION;
  readonly benchmarkRevision: typeof INTEGRATED_SOAK_REVISION;
  readonly ticket: "R1-06-integrated";
  readonly report: IntegratedSoakReport;
  readonly attestation: IntegratedSoakAttestation;
  readonly receiptHash: string;
}

export class IntegratedSoakFailure extends Error {
  readonly code:
    | "SYTUI_INTEGRATED_SOAK_INVALID_INPUT"
    | "SYTUI_INTEGRATED_SOAK_WORKLOAD_FAILED"
    | "SYTUI_INTEGRATED_SOAK_BUDGET_FAILED"
    | "SYTUI_INTEGRATED_SOAK_ATTESTATION_FAILED";

  constructor(code: IntegratedSoakFailure["code"], message: string) {
    super(message);
    this.name = "IntegratedSoakFailure";
    this.code = code;
  }
}

// The private key remains with the independent release runner. Shipping only
// this public key makes locally fabricated receipts fail closed.
export const INTEGRATED_SOAK_TRUSTED_PUBLIC_KEY_DER_BASE64 =
  "MCowBQYDK2VwAyEAqcgXsttMxPJ9xF14WLA3gRQydHgN8H/EZ0dFeiosQXQ=" as const;
export const INTEGRATED_SOAK_TRUSTED_ISSUER_FINGERPRINT =
  "f6f23760f46219a19d42851fc3c5f11fd42676aa6a23714328d3d3641d700c49" as const;

export async function runIntegratedSoak(
  options: IntegratedSoakRunOptions,
): Promise<IntegratedSoakReport> {
  validateProvenance(options.provenance);
  const budgets = normalizeBudgets(options.budgets);
  const clock = monotonicClock(options.nowMicros ?? defaultNowMicros);
  const measurements: IntegratedSoakMeasurement[] = [];
  const correctness: JsonValue[] = [];
  const coverage = new Set<IntegratedSoakCoverage>();
  let failure: string | null = null;

  for (const workloadId of INTEGRATED_SOAK_WORKLOADS) {
    const started = clock();
    let execution: IntegratedSoakExecution;
    try {
      execution = await options.runner.run(workloadId);
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : "unknown workload failure";
      throw new IntegratedSoakFailure(
        "SYTUI_INTEGRATED_SOAK_WORKLOAD_FAILED",
        `${workloadId} failed: ${detail}`,
      );
    }
    const latencyMicros = clock() - started;
    validateExecution(execution, workloadId, latencyMicros);
    for (const path of execution.coverage) coverage.add(path);
    correctness.push({
      correctness: execution.correctness,
      workloadId,
    });
    const withinBudget = withinBudgets(execution, latencyMicros, budgets);
    if (!withinBudget && failure === null) {
      failure = `${workloadId} exceeded an integrated soak budget`;
    }
    measurements.push(
      Object.freeze({
        correctnessHash: hashJson(execution.correctness),
        coverage: Object.freeze([...execution.coverage]),
        events: execution.events,
        heapUsedBytes: execution.heapUsedBytes,
        inputBytes: execution.inputBytes,
        latencyMicros,
        operations: execution.operations,
        queuePeak: execution.queuePeak,
        retainedItems: execution.retainedItems,
        rssBytes: execution.rssBytes,
        workloadId,
        withinBudget,
        writes: execution.writes,
      }),
    );
  }

  const missingCoverage = INTEGRATED_SOAK_COVERAGE.filter((path) => !coverage.has(path));
  if (missingCoverage.length > 0 && failure === null) {
    failure = `integrated soak missing required coverage: ${missingCoverage.join(", ")}`;
  }
  const limitations = [
    ...options.provenance.limitations,
    "trusted admission requires an independent Ed25519 release-runner attestation",
  ];
  const status: IntegratedSoakStatus = failure === null ? "passed" : "failed";
  return Object.freeze({
    benchmarkRevision: INTEGRATED_SOAK_REVISION,
    budgets,
    correctnessHash: hashJson(correctness),
    limitations: Object.freeze(uniqueStrings(limitations)),
    measurements: Object.freeze(measurements),
    missingCoverage: Object.freeze(missingCoverage),
    provenance: options.provenance,
    schemaVersion: INTEGRATED_SOAK_SCHEMA_VERSION,
    status,
    ticket: "R1-06-integrated",
    trusted: false,
  });
}

/**
 * Admit only a complete report signed by the pinned independent release key.
 * There is intentionally no local signing helper and no partial-report path.
 */
export function createIntegratedSoakReceipt(
  report: IntegratedSoakReport,
  attestation: IntegratedSoakAttestation,
): IntegratedSoakReceipt {
  validateReportForReceipt(report);
  validateAttestation(attestation, report);
  const unsigned = {
    attestation,
    benchmarkRevision: report.benchmarkRevision,
    report,
    schemaVersion: report.schemaVersion,
    ticket: report.ticket,
  } as const;
  return Object.freeze({
    ...unsigned,
    receiptHash: hashJson(unsigned),
  });
}

export function verifyIntegratedSoakReceipt(value: unknown): value is IntegratedSoakReceipt {
  try {
    if (value === null || typeof value !== "object") return false;
    const receipt = value as Partial<IntegratedSoakReceipt>;
    if (
      receipt.schemaVersion !== INTEGRATED_SOAK_SCHEMA_VERSION ||
      receipt.benchmarkRevision !== INTEGRATED_SOAK_REVISION ||
      receipt.ticket !== "R1-06-integrated" ||
      typeof receipt.receiptHash !== "string" ||
      receipt.report === undefined ||
      receipt.attestation === undefined
    ) {
      return false;
    }
    const admitted = createIntegratedSoakReceipt(receipt.report, receipt.attestation);
    return admitted.receiptHash === receipt.receiptHash;
  } catch {
    return false;
  }
}

export function integratedSoakReportHash(report: IntegratedSoakReport): string {
  validateReportShape(report);
  return hashJson(report);
}

function validateReportForReceipt(report: IntegratedSoakReport): void {
  validateReportShape(report);
  if (report.status !== "passed" || report.trusted) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_ATTESTATION_FAILED",
      "a complete passing but locally untrusted integrated soak report is required",
    );
  }
  if (
    report.missingCoverage.length > 0 ||
    report.measurements.length !== INTEGRATED_SOAK_WORKLOADS.length
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_ATTESTATION_FAILED",
      "partial integrated soak reports cannot be admitted",
    );
  }
}

function validateReportShape(value: unknown): asserts value is IntegratedSoakReport {
  if (!isRecord(value)) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      "integrated soak report is required",
    );
  }
  const report = value;
  if (
    report.schemaVersion !== INTEGRATED_SOAK_SCHEMA_VERSION ||
    report.benchmarkRevision !== INTEGRATED_SOAK_REVISION ||
    report.ticket !== "R1-06-integrated" ||
    !isRecord(report.provenance) ||
    !isReadonlyArray(report.measurements) ||
    !isReadonlyArray(report.missingCoverage) ||
    !isReadonlyArray(report.limitations)
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      "integrated soak report is malformed or incomplete",
    );
  }
  validateProvenance(report.provenance);
  if (
    !report.measurements.every(isMeasurement) ||
    !report.missingCoverage.every(isCoverage) ||
    !report.limitations.every((limitation) => typeof limitation === "string")
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      "integrated soak report contains malformed evidence",
    );
  }
  const workloadIds = report.measurements.map((measurement) => measurement.workloadId);
  if (
    report.measurements.length !== INTEGRATED_SOAK_WORKLOADS.length ||
    INTEGRATED_SOAK_WORKLOADS.some((workload) => !workloadIds.includes(workload))
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      "integrated soak report must contain every required workload exactly once",
    );
  }
}

function validateAttestation(
  attestation: IntegratedSoakAttestation,
  report: IntegratedSoakReport,
): void {
  if (
    attestation === null ||
    typeof attestation !== "object" ||
    attestation.algorithm !== "ed25519-sha256-report" ||
    attestation.issuerFingerprint !== INTEGRATED_SOAK_TRUSTED_ISSUER_FINGERPRINT ||
    attestation.publicKeyDerBase64 !== INTEGRATED_SOAK_TRUSTED_PUBLIC_KEY_DER_BASE64 ||
    attestation.reportHash !== integratedSoakReportHash(report) ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(attestation.signatureBase64)
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_ATTESTATION_FAILED",
      "integrated soak receipt requires an independent attestation for the exact report",
    );
  }
  let valid = false;
  try {
    const key = createPublicKey({
      format: "der",
      key: Buffer.from(INTEGRATED_SOAK_TRUSTED_PUBLIC_KEY_DER_BASE64, "base64"),
      type: "spki",
    });
    valid = verify(
      null,
      Buffer.from(attestation.reportHash, "utf8"),
      key,
      Buffer.from(attestation.signatureBase64, "base64"),
    );
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_ATTESTATION_FAILED",
      "integrated soak attestation signature is invalid",
    );
  }
}

function validateProvenance(value: unknown): asserts value is IntegratedSoakProvenance {
  if (!isRecord(value)) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      "integrated soak provenance is required",
    );
  }
  const provenance = value;
  const digest = /^[a-f0-9]{64}$/u;
  if (
    typeof provenance.artifactHash !== "string" ||
    !digest.test(provenance.artifactHash) ||
    typeof provenance.packageHash !== "string" ||
    !digest.test(provenance.packageHash) ||
    !isStringArray(provenance.sourcePaths) ||
    provenance.sourcePaths.length === 0 ||
    provenance.sourcePaths.some(
      (path) =>
        typeof path !== "string" ||
        path.length === 0 ||
        path.startsWith("/") ||
        path.includes(".."),
    ) ||
    new Set<string>(provenance.sourcePaths).size !== provenance.sourcePaths.length ||
    !isRecord(provenance.route) ||
    typeof provenance.route.routeId !== "string" ||
    provenance.route.routeId.length === 0 ||
    typeof provenance.route.routeHash !== "string" ||
    !digest.test(provenance.route.routeHash) ||
    typeof provenance.runtime !== "string" ||
    provenance.runtime.length === 0 ||
    provenance.apiSurface !== "packed-public-api" ||
    provenance.independentAttestation !== "required-external" ||
    !isStringArray(provenance.limitations)
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      "integrated soak provenance requires pinned artifact, package, route, and source identities",
    );
  }
}

function validateExecution(
  execution: IntegratedSoakExecution,
  workloadId: IntegratedSoakWorkload,
  latencyMicros: number,
): void {
  if (
    execution === null ||
    typeof execution !== "object" ||
    execution.workloadId !== workloadId ||
    !Array.isArray(execution.coverage) ||
    execution.coverage.length === 0 ||
    execution.coverage.some((path) => !isCoverage(path)) ||
    !Number.isSafeInteger(latencyMicros) ||
    latencyMicros < 0
  ) {
    throw new IntegratedSoakFailure(
      "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
      `${workloadId} returned malformed integrated soak evidence`,
    );
  }
  for (const [name, value] of numericExecutionFields(execution)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new IntegratedSoakFailure(
        "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
        `${workloadId} returned an invalid ${name} metric`,
      );
    }
  }
}

function numericExecutionFields(
  execution: IntegratedSoakExecution,
): readonly (readonly [string, number])[] {
  return [
    ["inputBytes", execution.inputBytes],
    ["events", execution.events],
    ["writes", execution.writes],
    ["operations", execution.operations],
    ["retainedItems", execution.retainedItems],
    ["queuePeak", execution.queuePeak],
    ["heapUsedBytes", execution.heapUsedBytes],
    ["rssBytes", execution.rssBytes],
  ];
}

function withinBudgets(
  execution: IntegratedSoakExecution,
  latencyMicros: number,
  budgets: IntegratedSoakBudgets,
): boolean {
  return (
    execution.inputBytes <= budgets.maxBytes &&
    execution.events <= budgets.maxEvents &&
    execution.writes <= budgets.maxWrites &&
    execution.retainedItems <= budgets.maxRetainedItems &&
    execution.queuePeak <= budgets.maxQueuePeak &&
    latencyMicros <= budgets.maxLatencyMicros &&
    execution.heapUsedBytes <= budgets.maxHeapUsedBytes &&
    execution.rssBytes <= budgets.maxRssBytes
  );
}

function normalizeBudgets(
  overrides: Partial<IntegratedSoakBudgets> | undefined,
): IntegratedSoakBudgets {
  const values = { ...INTEGRATED_SOAK_BUDGETS, ...overrides };
  for (const [name, value] of Object.entries(values)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new IntegratedSoakFailure(
        "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
        `integrated soak budget ${name} must be a non-negative safe integer`,
      );
    }
  }
  return Object.freeze(values);
}

function monotonicClock(read: () => number): () => number {
  let previous: number | undefined;
  return () => {
    let value: number;
    try {
      value = read();
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : "unknown clock failure";
      throw new IntegratedSoakFailure("SYTUI_INTEGRATED_SOAK_INVALID_INPUT", detail);
    }
    if (!Number.isSafeInteger(value) || value < 0 || (previous !== undefined && value < previous)) {
      throw new IntegratedSoakFailure(
        "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
        "integrated soak clock must be monotonic safe integers",
      );
    }
    previous = value;
    return value;
  };
}

function defaultNowMicros(): number {
  const now = process.hrtime.bigint() / 1_000n;
  return Number(now);
}

function hashJson(value: unknown): string {
  return sha256Text(serializeCanonicalJson(toJsonValue(value)));
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return isReadonlyArray(value) && value.every((entry) => typeof entry === "string");
}

function isWorkload(value: unknown): value is IntegratedSoakWorkload {
  return (
    typeof value === "string" && INTEGRATED_SOAK_WORKLOADS.some((workload) => workload === value)
  );
}

function isCoverage(value: unknown): value is IntegratedSoakCoverage {
  return typeof value === "string" && INTEGRATED_SOAK_COVERAGE.some((path) => path === value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isMeasurement(value: unknown): value is IntegratedSoakMeasurement {
  if (!isRecord(value) || !isWorkload(value.workloadId) || !isReadonlyArray(value.coverage)) {
    return false;
  }
  return (
    value.coverage.every(isCoverage) &&
    isNonNegativeSafeInteger(value.inputBytes) &&
    isNonNegativeSafeInteger(value.events) &&
    isNonNegativeSafeInteger(value.writes) &&
    isNonNegativeSafeInteger(value.operations) &&
    isNonNegativeSafeInteger(value.retainedItems) &&
    isNonNegativeSafeInteger(value.queuePeak) &&
    isNonNegativeSafeInteger(value.heapUsedBytes) &&
    isNonNegativeSafeInteger(value.rssBytes) &&
    isNonNegativeSafeInteger(value.latencyMicros) &&
    typeof value.correctnessHash === "string" &&
    typeof value.withinBudget === "boolean"
  );
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new IntegratedSoakFailure(
        "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
        "integrated soak evidence contains a non-finite number",
      );
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => toJsonValue(entry));
  if (typeof value === "object") {
    const record: { [key: string]: JsonValue } = {};
    for (const [key, entry] of Object.entries(value)) record[key] = toJsonValue(entry);
    return record;
  }
  throw new IntegratedSoakFailure(
    "SYTUI_INTEGRATED_SOAK_INVALID_INPUT",
    "integrated soak evidence contains a non-JSON value",
  );
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set<string>(values)];
}
