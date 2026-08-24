import { serializeCanonicalJson, sha256Text, type JsonValue } from "@sytui/spec";

export const PHYSICAL_ROUTE_MATRIX_REVISION = "sytui.physical-route:0.2" as const;
export const PHYSICAL_ROUTE_MATRIX_SCHEMA_VERSION = 1 as const;

export const PHYSICAL_ROUTE_TARGETS = Object.freeze([
  terminalTarget("posix-pty-darwin-arm64", "terminal", "darwin", "arm64", "posix-pty", "posix-pty"),
  terminalTarget("posix-pty-linux-x64", "terminal", "linux", "x64", "posix-pty", "posix-pty"),
  terminalTarget("conpty-win32-x64", "terminal", "win32", "x64", "conpty", "conpty"),
  terminalTarget("tmux-darwin-arm64", "terminal", "darwin", "arm64", "tmux", "multiplexer"),
  terminalTarget("zellij-linux-x64", "terminal", "linux", "x64", "zellij", "multiplexer"),
  terminalTarget("screen-linux-x64", "terminal", "linux", "x64", "screen", "multiplexer"),
  terminalTarget("ssh-linux-x64", "terminal", "linux", "x64", "ssh", "ssh"),
  terminalTarget("proxy-linux-x64", "terminal", "linux", "x64", "proxy", "proxy"),
  terminalTarget("suspend-linux-x64", "terminal", "linux", "x64", "suspend", "suspend"),
  terminalTarget("termux-android-arm64-phone", "terminal", "android", "arm64", "termux", "mobile", {
    columns: 20,
    rows: 8,
  }),
  accessibilityTarget("at-spi-linux-x64", "linux", "x64", "at-spi"),
  accessibilityTarget("uia-win32-x64", "win32", "x64", "uia"),
  accessibilityTarget("ax-darwin-arm64", "darwin", "arm64", "ax"),
] as const);

const ROUTE_NAMES = new Set<PhysicalRoute>(PHYSICAL_ROUTE_TARGETS.map((item) => item.route));
const ROUTE_CLASS_NAMES = new Set<PhysicalRouteClass>(
  PHYSICAL_ROUTE_TARGETS.map((item) => item.routeClass),
);
const APPROVED_TARGETS = new Map<string, PhysicalRouteTarget>(
  PHYSICAL_ROUTE_TARGETS.map((item) => [item.id, item]),
);
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]{64,}$/u;
const ROUTE_STATUSES = ["passed", "failed", "conditional", "unavailable"] as const;
const PHYSICAL_ROUTE_RECEIPT_FIELDS = Object.freeze([
  "schemaVersion",
  "revision",
  "status",
  "targetId",
  "route",
  "routeClass",
  "implementationCommit",
  "fixtureDigest",
  "observedAt",
  "issuer",
  "keyId",
  "trustAnchor",
  "trustAnchorDigest",
  "source",
  "sourceDigest",
  "capabilityDigest",
  "evidenceDigest",
  "signature",
] as const);
const VERIFIED_RECEIPTS = new WeakSet<object>();

export type PhysicalRoute =
  | "posix-pty"
  | "conpty"
  | "tmux"
  | "zellij"
  | "screen"
  | "ssh"
  | "proxy"
  | "suspend"
  | "termux"
  | "at-spi"
  | "uia"
  | "ax";
export type PhysicalRouteClass =
  | "posix-pty"
  | "conpty"
  | "multiplexer"
  | "ssh"
  | "proxy"
  | "suspend"
  | "mobile"
  | "accessibility";
export type PhysicalRouteMatrix = "terminal" | "accessibility";
export type PhysicalRouteStatus = (typeof ROUTE_STATUSES)[number];
export type PhysicalRoutePlatform = "darwin" | "linux" | "win32" | "android";
export type PhysicalRouteArchitecture = "arm64" | "x64";

export interface PhysicalRouteViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface PhysicalRouteTarget {
  readonly id: string;
  readonly matrix: PhysicalRouteMatrix;
  readonly platform: PhysicalRoutePlatform;
  readonly architecture: PhysicalRouteArchitecture;
  readonly route: PhysicalRoute;
  readonly routeClass: PhysicalRouteClass;
  readonly capabilityRequirements: readonly string[];
  readonly viewport: PhysicalRouteViewport | null;
  readonly nextCommand: string;
}

export interface PhysicalRouteReceipt {
  readonly schemaVersion: 1;
  readonly revision: typeof PHYSICAL_ROUTE_MATRIX_REVISION;
  readonly status: "verified";
  readonly targetId: string;
  readonly route: PhysicalRoute;
  readonly routeClass: PhysicalRouteClass;
  readonly implementationCommit: string;
  readonly fixtureDigest: string;
  readonly observedAt: string;
  /** Stable external issuer identity; it is not trusted until admitted. */
  readonly issuer: string;
  /** External key identity used to verify `signature`. */
  readonly keyId: string;
  /** External trust registry identity; the verifier must pin its bytes. */
  readonly trustAnchor: string;
  readonly trustAnchorDigest: string;
  readonly source: string;
  readonly sourceDigest: string;
  readonly capabilityDigest: string;
  readonly evidenceDigest: string;
  /** Base64url Ed25519 (or equivalent release-policy) signature. */
  readonly signature: string;
}

export type PhysicalRouteVerifiedReceipt = PhysicalRouteReceipt;

export interface PhysicalRouteReceiptBinding {
  readonly targetId: string;
  readonly route: PhysicalRoute;
  readonly routeClass: PhysicalRouteClass;
  readonly implementationCommit: string;
  readonly fixtureDigest: string;
  readonly observedAt: string;
  readonly capabilities: readonly string[];
}

/**
 * Verification belongs to the dedicated release worker, not this diagnostic
 * harness. The callback must verify the canonical payload with a pinned key.
 */
export interface PhysicalRouteReceiptVerifier {
  readonly issuer: string;
  readonly keyId: string;
  readonly trustAnchor: string;
  readonly trustAnchorDigest: string;
  readonly verifySignature: (payload: string, signature: string) => boolean;
}

export interface PhysicalRouteObservation {
  readonly status: PhysicalRouteStatus;
  readonly capabilities: readonly string[];
  readonly receipt: PhysicalRouteReceipt | null;
  readonly reason: string;
}

export interface PhysicalRouteMatrixInput {
  readonly testDate: string;
  readonly implementationCommit: string;
  readonly fixtureDigest: string;
  readonly targets?: readonly PhysicalRouteTarget[];
  readonly observations: Readonly<Record<string, PhysicalRouteObservation>>;
}

export interface PhysicalRouteCaseResult {
  readonly id: string;
  readonly matrix: PhysicalRouteMatrix;
  readonly platform: PhysicalRoutePlatform;
  readonly architecture: PhysicalRouteArchitecture;
  readonly route: PhysicalRoute;
  readonly routeClass: PhysicalRouteClass;
  readonly viewport: PhysicalRouteViewport | null;
  readonly status: PhysicalRouteStatus;
  readonly physicalRouteClaim: boolean;
  readonly accessibilityClaim: boolean;
  readonly capabilities: readonly string[];
  readonly missingCapabilities: readonly string[];
  readonly reason: string;
  readonly nextCommand: string;
  readonly receiptDigest: string | null;
}

export interface PhysicalRouteCoverage {
  readonly status: "enabled" | "disabled";
  readonly caseIds: readonly string[];
  readonly reason: string;
}

export interface PhysicalRouteMatrixReport {
  readonly schemaVersion: 1;
  readonly revision: typeof PHYSICAL_ROUTE_MATRIX_REVISION;
  readonly testDate: string;
  readonly implementationCommit: string;
  readonly fixtureDigest: string;
  readonly cases: readonly PhysicalRouteCaseResult[];
  readonly coverage: Readonly<Record<string, PhysicalRouteCoverage>>;
  readonly claims: Readonly<{
    readonly physicalRouteClaims: number;
    readonly accessibilityClaims: number;
    readonly mobileRouteClaims: number;
    readonly conditionalOrUnavailable: number;
  }>;
  readonly status: "passed" | "failed" | "conditional";
  readonly failClosed: true;
  readonly blockers: readonly PhysicalRouteBlocker[];
  readonly reportDigest: string;
}

export interface PhysicalRouteBlocker {
  readonly caseId: string;
  readonly reason: string;
  readonly nextCommand: string;
}

export function createPhysicalRouteReceiptBinding(
  target: PhysicalRouteTarget,
  input: Pick<PhysicalRouteMatrixInput, "testDate" | "implementationCommit" | "fixtureDigest">,
  capabilities: readonly string[],
): PhysicalRouteReceiptBinding {
  validateBindingInput(target, input, capabilities);
  return Object.freeze({
    targetId: target.id,
    route: target.route,
    routeClass: target.routeClass,
    implementationCommit: input.implementationCommit,
    fixtureDigest: input.fixtureDigest,
    observedAt: input.testDate,
    capabilities: Object.freeze([...new Set<string>(capabilities)].toSorted()),
  });
}

/**
 * Return the exact canonical payload a release worker must sign. This helper
 * only derives bytes; it never marks a receipt as trusted.
 */
export function serializePhysicalRouteReceiptPayload(
  receipt: PhysicalRouteReceipt,
  binding: PhysicalRouteReceiptBinding,
): string {
  validateReceiptShape(receipt);
  validateBindingShape(binding);
  const evidence = receiptEvidence(receipt, binding);
  return serializeCanonicalJson({ ...evidence, evidenceDigest: hashJson(evidence) });
}

/**
 * Admit a receipt only after an external release verifier authenticates it.
 * The returned object carries an in-process opaque brand. Hash-shaped fixture
 * objects and copies of an admitted receipt remain diagnostic-only.
 */
export function verifyPhysicalRouteReceipt(
  candidate: unknown,
  binding: PhysicalRouteReceiptBinding,
  verifier: PhysicalRouteReceiptVerifier,
): PhysicalRouteVerifiedReceipt | null {
  validateBindingShape(binding);
  validateVerifier(verifier);
  const receipt = parsePhysicalRouteReceipt(candidate);
  if (receipt === null) return null;
  if (!receiptMatchesBinding(receipt, binding)) return null;
  if (
    receipt.issuer !== verifier.issuer ||
    receipt.keyId !== verifier.keyId ||
    receipt.trustAnchor !== verifier.trustAnchor ||
    receipt.trustAnchorDigest !== verifier.trustAnchorDigest
  ) {
    return null;
  }
  const payload = serializePhysicalRouteReceiptPayload(receipt, binding);
  if (
    receipt.sourceDigest !== sha256Text(receipt.source) ||
    receipt.capabilityDigest !== hashJson(binding.capabilities) ||
    receipt.evidenceDigest !== hashJson(receiptEvidence(receipt, binding))
  ) {
    return null;
  }
  if (!verifier.verifySignature(payload, receipt.signature)) return null;
  const admitted = Object.freeze({ ...receipt });
  VERIFIED_RECEIPTS.add(admitted);
  return admitted;
}

export function runPhysicalRouteMatrix(input: PhysicalRouteMatrixInput): PhysicalRouteMatrixReport {
  validateInput(input);
  const targets = input.targets ?? PHYSICAL_ROUTE_TARGETS;
  validateTargets(targets);
  const cases = Object.freeze(
    targets.map((item) => evaluateCase(item, input.observations[item.id], input)),
  );
  const blockers = Object.freeze(
    cases
      .filter((item) => item.status !== "passed")
      .map((item) => ({ caseId: item.id, reason: item.reason, nextCommand: item.nextCommand })),
  );
  const coverage = buildCoverage(cases);
  const status: PhysicalRouteMatrixReport["status"] = cases.some((item) => item.status === "failed")
    ? "failed"
    : blockers.length > 0
      ? "conditional"
      : "passed";
  const unsigned = {
    schemaVersion: PHYSICAL_ROUTE_MATRIX_SCHEMA_VERSION,
    revision: PHYSICAL_ROUTE_MATRIX_REVISION,
    testDate: input.testDate,
    implementationCommit: input.implementationCommit,
    fixtureDigest: input.fixtureDigest,
    cases,
    coverage,
    claims: Object.freeze({
      physicalRouteClaims: cases.filter((item) => item.physicalRouteClaim).length,
      accessibilityClaims: cases.filter((item) => item.accessibilityClaim).length,
      mobileRouteClaims: cases.filter((item) => item.viewport !== null && item.physicalRouteClaim)
        .length,
      conditionalOrUnavailable: cases.filter(
        (item) => item.status === "conditional" || item.status === "unavailable",
      ).length,
    }),
    status,
    failClosed: true as const,
    blockers,
  };
  return Object.freeze({ ...unsigned, reportDigest: hashJson(unsigned) });
}

export function serializePhysicalRouteMatrixReport(report: PhysicalRouteMatrixReport): string {
  validateReport(report);
  return `${serializeCanonicalJson(toJsonValue(report))}\n`;
}

function terminalTarget(
  id: string,
  matrix: "terminal",
  platform: PhysicalRoutePlatform,
  architecture: PhysicalRouteArchitecture,
  route: Exclude<PhysicalRoute, "at-spi" | "uia" | "ax">,
  routeClass: Exclude<PhysicalRouteClass, "accessibility">,
  viewport: PhysicalRouteViewport | null = null,
): PhysicalRouteTarget {
  const capabilities = ["pty", "resize", "split-input", "restoration"];
  if (route === "conpty") capabilities.push("conpty");
  if (["tmux", "zellij", "screen"].includes(route)) capabilities.push("multiplexer");
  if (route === "ssh") capabilities.push("ssh");
  if (route === "proxy") capabilities.push("proxy");
  if (route === "suspend") capabilities.push("suspend");
  if (route === "termux") capabilities.push("termux", "phone-sized");
  return Object.freeze({
    id,
    matrix,
    platform,
    architecture,
    route,
    routeClass,
    capabilityRequirements: Object.freeze(capabilities),
    viewport,
    nextCommand: `run the ${route} route on a ${platform} ${architecture} worker and attach a trusted receipt`,
  });
}

function accessibilityTarget(
  id: string,
  platform: Exclude<PhysicalRoutePlatform, "android">,
  architecture: PhysicalRouteArchitecture,
  route: "at-spi" | "uia" | "ax",
): PhysicalRouteTarget {
  return Object.freeze({
    id,
    matrix: "accessibility",
    platform,
    architecture,
    route,
    routeClass: "accessibility",
    capabilityRequirements: Object.freeze(["native-accessibility", route]),
    viewport: null,
    nextCommand: `configure a cooperating ${route} accessibility host and attach a trusted receipt`,
  });
}

function evaluateCase(
  routeTarget: PhysicalRouteTarget,
  observation: PhysicalRouteObservation | undefined,
  input: PhysicalRouteMatrixInput,
): PhysicalRouteCaseResult {
  const candidate = observation ?? {
    status: "unavailable" as const,
    capabilities: [],
    receipt: null,
    reason: "no capability-gated receipt was supplied",
  };
  validateObservation(candidate, routeTarget);
  const capabilities = [...new Set<string>(candidate.capabilities)].toSorted();
  const missingCapabilities = routeTarget.capabilityRequirements.filter(
    (name) => !capabilities.includes(name),
  );
  const receiptValid =
    candidate.receipt !== null &&
    VERIFIED_RECEIPTS.has(candidate.receipt) &&
    validReceipt(candidate.receipt, routeTarget, input, capabilities);
  let status = candidate.status;
  let reason = candidate.reason;
  if (candidate.status === "passed" && missingCapabilities.length > 0) {
    status = "failed";
    reason = `verified route is missing capabilities: ${missingCapabilities.join(", ")}`;
  } else if (candidate.status === "passed" && !receiptValid) {
    status = "conditional";
    reason = "diagnostic route observation has no externally verified release receipt";
  }
  const claimed = status === "passed" && receiptValid && missingCapabilities.length === 0;
  return Object.freeze({
    id: routeTarget.id,
    matrix: routeTarget.matrix,
    platform: routeTarget.platform,
    architecture: routeTarget.architecture,
    route: routeTarget.route,
    routeClass: routeTarget.routeClass,
    viewport: routeTarget.viewport,
    status,
    physicalRouteClaim: claimed && routeTarget.matrix === "terminal",
    accessibilityClaim: claimed && routeTarget.matrix === "accessibility",
    capabilities: Object.freeze(capabilities),
    missingCapabilities: Object.freeze(missingCapabilities),
    reason,
    nextCommand: status === "passed" ? "none" : routeTarget.nextCommand,
    receiptDigest: candidate.receipt !== null ? hashJson(candidate.receipt) : null,
  });
}

function buildCoverage(
  cases: readonly PhysicalRouteCaseResult[],
): Readonly<Record<string, PhysicalRouteCoverage>> {
  const names = new Set<PhysicalRoute>(cases.map((item) => item.route));
  const coverage: Record<string, PhysicalRouteCoverage> = {};
  for (const name of names) {
    const matching = cases.filter((item) => item.route === name);
    const enabled = matching.every((item) => item.status === "passed");
    coverage[name] = Object.freeze({
      status: enabled ? "enabled" : "disabled",
      caseIds: Object.freeze(matching.map((item) => item.id)),
      reason: enabled
        ? "all capability-gated cases passed"
        : "one or more route cases is conditional, unavailable, or failed",
    });
  }
  return Object.freeze(coverage);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  fields: readonly string[],
): boolean {
  const expected = new Set<string>(fields);
  const actual = Object.keys(value);
  return actual.length === fields.length && actual.every((field) => expected.has(field));
}

function validateBindingInput(
  target: PhysicalRouteTarget,
  input: Pick<PhysicalRouteMatrixInput, "testDate" | "implementationCommit" | "fixtureDigest">,
  capabilities: readonly string[],
): void {
  if (!isApprovedTarget(target)) {
    throw new Error("physical route receipt target is not approved");
  }
  if (
    !DATE_PATTERN.test(input.testDate) ||
    !COMMIT_PATTERN.test(input.implementationCommit) ||
    !SHA256_PATTERN.test(input.fixtureDigest)
  ) {
    throw new Error("physical route receipt binding has invalid matrix identity");
  }
  if (
    capabilities.length === 0 ||
    new Set<string>(capabilities).size !== capabilities.length ||
    capabilities.some((capability) => capability.trim().length === 0)
  ) {
    throw new Error("physical route receipt binding has invalid capabilities");
  }
}

function validateBindingShape(binding: PhysicalRouteReceiptBinding): void {
  if (
    !isRecord(binding) ||
    !isApprovedBinding(binding) ||
    !COMMIT_PATTERN.test(binding.implementationCommit) ||
    !SHA256_PATTERN.test(binding.fixtureDigest) ||
    !DATE_PATTERN.test(binding.observedAt) ||
    !Array.isArray(binding.capabilities) ||
    binding.capabilities.length === 0 ||
    new Set<string>(binding.capabilities).size !== binding.capabilities.length ||
    binding.capabilities.some(
      (capability) => typeof capability !== "string" || capability.trim().length === 0,
    )
  ) {
    throw new Error("physical route receipt binding is malformed");
  }
}

function validateVerifier(verifier: PhysicalRouteReceiptVerifier): void {
  if (
    !isRecord(verifier) ||
    typeof verifier.issuer !== "string" ||
    verifier.issuer.trim().length === 0 ||
    typeof verifier.keyId !== "string" ||
    verifier.keyId.trim().length === 0 ||
    typeof verifier.trustAnchor !== "string" ||
    verifier.trustAnchor.trim().length === 0 ||
    !SHA256_PATTERN.test(verifier.trustAnchorDigest) ||
    typeof verifier.verifySignature !== "function"
  ) {
    throw new Error("physical route receipt verifier is malformed");
  }
}

function parsePhysicalRouteReceipt(value: unknown): PhysicalRouteReceipt | null {
  if (!isRecord(value) || !hasExactKeys(value, PHYSICAL_ROUTE_RECEIPT_FIELDS)) return null;
  const schemaVersion = value.schemaVersion;
  const revision = value.revision;
  const status = value.status;
  const targetId = value.targetId;
  const route = value.route;
  const routeClass = value.routeClass;
  const implementationCommit = value.implementationCommit;
  const fixtureDigest = value.fixtureDigest;
  const observedAt = value.observedAt;
  const issuer = value.issuer;
  const keyId = value.keyId;
  const trustAnchor = value.trustAnchor;
  const trustAnchorDigest = value.trustAnchorDigest;
  const source = value.source;
  const sourceDigest = value.sourceDigest;
  const capabilityDigest = value.capabilityDigest;
  const evidenceDigest = value.evidenceDigest;
  const signature = value.signature;
  const routeName = [...ROUTE_NAMES].find((candidate) => candidate === route);
  const routeClassName = [...ROUTE_CLASS_NAMES].find((candidate) => candidate === routeClass);
  if (
    schemaVersion !== 1 ||
    revision !== PHYSICAL_ROUTE_MATRIX_REVISION ||
    status !== "verified" ||
    typeof targetId !== "string" ||
    routeName === undefined ||
    routeClassName === undefined ||
    typeof implementationCommit !== "string" ||
    typeof fixtureDigest !== "string" ||
    typeof observedAt !== "string" ||
    typeof issuer !== "string" ||
    typeof keyId !== "string" ||
    typeof trustAnchor !== "string" ||
    typeof trustAnchorDigest !== "string" ||
    typeof source !== "string" ||
    typeof sourceDigest !== "string" ||
    typeof capabilityDigest !== "string" ||
    typeof evidenceDigest !== "string" ||
    typeof signature !== "string"
  ) {
    return null;
  }
  const receipt: PhysicalRouteReceipt = {
    schemaVersion,
    revision,
    status,
    targetId,
    route: routeName,
    routeClass: routeClassName,
    implementationCommit,
    fixtureDigest,
    observedAt,
    issuer,
    keyId,
    trustAnchor,
    trustAnchorDigest,
    source,
    sourceDigest,
    capabilityDigest,
    evidenceDigest,
    signature,
  };
  return validReceiptFields(receipt) ? Object.freeze(receipt) : null;
}

function validReceiptFields(receipt: PhysicalRouteReceipt): boolean {
  return (
    receipt.schemaVersion === 1 &&
    receipt.revision === PHYSICAL_ROUTE_MATRIX_REVISION &&
    receipt.status === "verified" &&
    typeof receipt.targetId === "string" &&
    ROUTE_NAMES.has(receipt.route) &&
    typeof receipt.routeClass === "string" &&
    COMMIT_PATTERN.test(receipt.implementationCommit) &&
    SHA256_PATTERN.test(receipt.fixtureDigest) &&
    DATE_PATTERN.test(receipt.observedAt) &&
    typeof receipt.issuer === "string" &&
    receipt.issuer.trim().length > 0 &&
    typeof receipt.keyId === "string" &&
    receipt.keyId.trim().length > 0 &&
    typeof receipt.trustAnchor === "string" &&
    receipt.trustAnchor.trim().length > 0 &&
    SHA256_PATTERN.test(receipt.trustAnchorDigest) &&
    typeof receipt.source === "string" &&
    receipt.source.trim().length > 0 &&
    receipt.source.length <= 512 &&
    SHA256_PATTERN.test(receipt.sourceDigest) &&
    SHA256_PATTERN.test(receipt.capabilityDigest) &&
    SHA256_PATTERN.test(receipt.evidenceDigest) &&
    BASE64URL_PATTERN.test(receipt.signature)
  );
}

function validateReceiptShape(receipt: PhysicalRouteReceipt): void {
  if (
    !isRecord(receipt) ||
    !hasExactKeys(receipt, PHYSICAL_ROUTE_RECEIPT_FIELDS) ||
    !validReceiptFields(receipt)
  ) {
    throw new Error("physical route receipt is malformed");
  }
}

function receiptMatchesBinding(
  receipt: PhysicalRouteReceipt,
  binding: PhysicalRouteReceiptBinding,
): boolean {
  return (
    receipt.targetId === binding.targetId &&
    receipt.route === binding.route &&
    receipt.routeClass === binding.routeClass &&
    receipt.implementationCommit === binding.implementationCommit &&
    receipt.fixtureDigest === binding.fixtureDigest &&
    receipt.observedAt === binding.observedAt
  );
}

function receiptEvidence(
  receipt: PhysicalRouteReceipt,
  binding: PhysicalRouteReceiptBinding,
): Readonly<Record<string, JsonValue>> {
  return Object.freeze({
    schemaVersion: receipt.schemaVersion,
    revision: receipt.revision,
    status: receipt.status,
    targetId: binding.targetId,
    route: binding.route,
    routeClass: binding.routeClass,
    implementationCommit: binding.implementationCommit,
    fixtureDigest: binding.fixtureDigest,
    observedAt: binding.observedAt,
    issuer: receipt.issuer,
    keyId: receipt.keyId,
    trustAnchor: receipt.trustAnchor,
    trustAnchorDigest: receipt.trustAnchorDigest,
    source: receipt.source,
    sourceDigest: receipt.sourceDigest,
    capabilityDigest: receipt.capabilityDigest,
    capabilities: Object.freeze([...binding.capabilities].toSorted()),
  });
}

function validateInput(input: PhysicalRouteMatrixInput): void {
  if (
    !DATE_PATTERN.test(input.testDate) ||
    Number.isNaN(Date.parse(`${input.testDate}T00:00:00Z`))
  ) {
    throw new Error("physical route matrix testDate must be an ISO calendar date");
  }
  if (!COMMIT_PATTERN.test(input.implementationCommit)) {
    throw new Error("physical route matrix implementationCommit must be a Git commit");
  }
  if (!SHA256_PATTERN.test(input.fixtureDigest)) {
    throw new Error("physical route matrix fixtureDigest must be a SHA-256 digest");
  }
}

function validateTargets(targets: readonly PhysicalRouteTarget[]): void {
  if (targets.length === 0 || targets.length > 64) {
    throw new Error("physical route matrix requires one through 64 targets");
  }
  const ids = new Set<string>();
  for (const item of targets) {
    if (ids.has(item.id) || !isApprovedTarget(item)) {
      throw new Error(`physical route matrix target ${item.id} is duplicated or not approved`);
    }
    ids.add(item.id);
    if (!ROUTE_NAMES.has(item.route))
      throw new Error(`physical route ${item.route} is not approved`);
    if (item.viewport !== null && (item.viewport.columns < 20 || item.viewport.rows < 8)) {
      throw new Error(`physical route target ${item.id} is below the supported 20x8 viewport`);
    }
  }
}

function isApprovedBinding(
  value: Readonly<Partial<PhysicalRouteReceiptBinding>>,
): value is PhysicalRouteReceiptBinding {
  if (typeof value.targetId !== "string") return false;
  const approved = APPROVED_TARGETS.get(value.targetId);
  return (
    approved !== undefined &&
    value.route === approved.route &&
    value.routeClass === approved.routeClass
  );
}

function isApprovedTarget(target: PhysicalRouteTarget): boolean {
  const approved = APPROVED_TARGETS.get(target.id);
  if (approved === undefined) return false;
  if (
    target.matrix !== approved.matrix ||
    target.platform !== approved.platform ||
    target.architecture !== approved.architecture ||
    target.route !== approved.route ||
    target.routeClass !== approved.routeClass ||
    target.nextCommand !== approved.nextCommand
  ) {
    return false;
  }
  if (!sameViewport(target.viewport, approved.viewport)) return false;
  return (
    target.capabilityRequirements.length === approved.capabilityRequirements.length &&
    target.capabilityRequirements.every(
      (capability, index) => capability === approved.capabilityRequirements[index],
    )
  );
}

function sameViewport(
  left: PhysicalRouteViewport | null,
  right: PhysicalRouteViewport | null,
): boolean {
  return left === null || right === null
    ? left === right
    : left.columns === right.columns && left.rows === right.rows;
}

function validateObservation(
  observation: PhysicalRouteObservation,
  routeTarget: PhysicalRouteTarget,
): void {
  if (!ROUTE_STATUSES.includes(observation.status)) {
    throw new Error(`physical route target ${routeTarget.id} has an unsupported status`);
  }
  if (observation.reason.trim().length === 0) {
    throw new Error(`physical route target ${routeTarget.id} requires a reason`);
  }
  const names = new Set<string>(observation.capabilities);
  if (
    names.size !== observation.capabilities.length ||
    observation.capabilities.some((name) => name.trim() === "")
  ) {
    throw new Error(`physical route target ${routeTarget.id} has invalid capabilities`);
  }
  if (observation.receipt !== null && parsePhysicalRouteReceipt(observation.receipt) === null) {
    throw new Error(`physical route target ${routeTarget.id} has a malformed receipt`);
  }
}

function validReceipt(
  receipt: PhysicalRouteReceipt,
  routeTarget: PhysicalRouteTarget,
  input: PhysicalRouteMatrixInput,
  capabilities: readonly string[],
): boolean {
  if (!validReceiptFields(receipt) || capabilities.length === 0) return false;
  const binding = createPhysicalRouteReceiptBinding(routeTarget, input, capabilities);
  return (
    receiptMatchesBinding(receipt, binding) &&
    receipt.sourceDigest === sha256Text(receipt.source) &&
    receipt.capabilityDigest === hashJson(binding.capabilities) &&
    receipt.evidenceDigest === hashJson(receiptEvidence(receipt, binding))
  );
}

function validateReport(report: PhysicalRouteMatrixReport): void {
  if (report.schemaVersion !== 1 || report.revision !== PHYSICAL_ROUTE_MATRIX_REVISION) {
    throw new Error("physical route matrix report schema is unsupported");
  }
  if (!report.failClosed || !SHA256_PATTERN.test(report.reportDigest)) {
    throw new Error("physical route matrix report is not fail-closed or has an invalid digest");
  }
  const { reportDigest: _, ...unsigned } = report;
  if (hashJson(unsigned) !== report.reportDigest) {
    throw new Error("physical route matrix report digest does not match its contents");
  }
}

function hashJson(value: unknown): string {
  return sha256Text(serializeCanonicalJson(toJsonValue(value)));
}

function toJsonValue(value: unknown): JsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("physical route matrix contains a non-finite number");
    return value;
  }
  if (Array.isArray(value)) return Object.freeze(value.map((entry) => toJsonValue(entry)));
  if (typeof value === "object") {
    const object: { [key: string]: JsonValue } = {};
    for (const [key, entry] of Object.entries(value)) object[key] = toJsonValue(entry);
    return Object.freeze(object);
  }
  throw new Error("physical route matrix contains a non-JSON value");
}
