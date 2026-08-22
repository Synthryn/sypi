#!/usr/bin/env node
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION } from "@sytui/spec";
import { auditQuality, collectQualityInput } from "./check-quality.mjs";
import { auditSecurity, collectSecurityInput } from "./check-security.mjs";
const ROOT = resolve(import.meta.dirname, "../..");
export const RELEASE_LAB_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/release-lab-cases.json",
);
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const NONCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/u;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/u;
const PLATFORM_PATTERN = /^(?:darwin|linux|win32)$/u;
const ARCHITECTURES = new Set([
  "arm",
  "arm64",
  "ia32",
  "ppc64",
  "ppc64le",
  "riscv64",
  "s390x",
  "x64",
]);
const MATRICES = new Set(["terminal", "accessibility", "install"]);
const STATUSES = new Set(["passed", "failed", "conditional", "unavailable"]);
const MAX_CASES = 64;
const CASE_KINDS = new Map([
  ["terminal", new Set(["physical-route"])],
  ["accessibility", new Set(["bridge-free-pty", "native-bridge"])],
  [
    "install",
    new Set(["manifest-audit", "manifest-negative", "upgrade-recovery", "packed-install"]),
  ],
]);
const REQUIRED_COVERAGE = new Set([
  "terminal-route",
  "terminal-color",
  "terminal-brand",
  "accessibility-tree",
  "accessibility-screenshot",
  "accessibility-profile",
  "install-audit",
  "install-refusal",
  "install-upgrade-recovery",
  "install-packed-install",
]);
const ROUTE_RECEIPT_FIELDS = [
  "schemaVersion",
  "ticket",
  "targetId",
  "jobId",
  "platform",
  "architecture",
  "route",
  "workerId",
  "receiptId",
  "observedAt",
  "source",
  "attestation",
];
const ROUTE_ATTESTATION_FIELDS = [
  "schemaVersion",
  "algorithm",
  "issuer",
  "keyId",
  "workerId",
  "targetId",
  "jobId",
  "platform",
  "architecture",
  "route",
  "receiptId",
  "observedAt",
  "source",
  "commit",
  "specRevision",
  "fixtureDigest",
  "probe",
  "scenarioResults",
  "scenarioDigests",
  "signature",
];
const ROUTE_PROBE_FIELDS = [
  "routeObserved",
  "ptyObserved",
  "conptyObserved",
  "multiplexerObserved",
];
const ROUTE_SCENARIO_NAMES = Object.freeze(
  "resize splitInput splitProbe teardown restoration partialWriter suspend".split(" "),
);
const ROUTE_SCENARIO_NAME_SET = new Set(ROUTE_SCENARIO_NAMES);
const ROUTE_TRUSTED_ISSUER = "sytui-controlled-ci";
const ROUTE_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{64,}$/u;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const ROUTE_TRUST_ENV = "SYTUI_ROUTE_ATTESTATION_TRUST_PATH";
const ROUTE_TRUST_DIGEST_ENV = "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256";
const ROUTE_ADMISSION_ENV = "SYTUI_ROUTE_ADMISSION_PATH";
const ROUTE_ADMISSION_MARKER_ENV = "SYTUI_ROUTE_ADMISSION_MARKER_PATH";
const ROUTE_ADMISSION_CONSUMER_COMMAND_ENV = "SYTUI_ROUTE_ADMISSION_CONSUMER_COMMAND";
const ROUTE_ADMISSION_CONSUME_RESPONSE_ENV = "SYTUI_ROUTE_ADMISSION_CONSUME_RESPONSE_PATH";
const ROUTE_ADMISSION_ISSUER = "sytui-controlled-release-admission";
const ROUTE_ADMISSION_MARKER_ISSUER = "sytui-controlled-release-run";
const ROUTE_ADMISSION_CONSUMER_ISSUER = "sytui-controlled-route-consumer";
const ROUTE_ADMISSION_TARGET_FIELDS = [
  "targetId",
  "jobId",
  "platform",
  "architecture",
  "route",
  "workerId",
  "receiptId",
  "observedAt",
  "receiptDigest",
  "attestationDigest",
  "probeDigest",
  "sourceDigest",
];
const ROUTE_ADMISSION_FIELDS = [
  "schemaVersion",
  "algorithm",
  "issuer",
  "keyId",
  "runId",
  "commit",
  "fixtureDigest",
  "trustDigest",
  "targets",
  "signature",
];
const ROUTE_ADMISSION_CONSUME_RESPONSE_FIELDS = [
  "schemaVersion",
  "algorithm",
  "issuer",
  "keyId",
  "challenge",
  "nonce",
  "runId",
  "markerDigest",
  "admissionDigest",
  "evidenceDigest",
  "status",
  "consumedAt",
  "signature",
];
const ROUTE_CONTROL_PLANE_ROOT_KEY_ID = "sytui-control-plane-root-01";
const ROUTE_CONTROL_PLANE_ROOT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2Vhs3a4+Ms7HupYTszIDRnqQQAl5uKj/aEUXsL1qaAo=
-----END PUBLIC KEY-----`;
const ROUTE_CONTROL_PLANE_ROOT_DIGEST =
  "7fcf98f4610c4dac6c313b79482eb8143354517228d74150bcd1bc4a499ba961";
const ROUTE_ADMISSION_CONSUMER_KEY_ID = "sytui-route-consumer-01";
// The consumer key is provisioned by the control-plane service, not by this
// repository. Its private key must never be available to the release runner.
const ROUTE_ADMISSION_CONSUMER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEArbXwE+gUmwd1rdRG5gieym82fmjJAuG6HAyUJvKC3/M=
-----END PUBLIC KEY-----`;
const ROUTE_ADMISSION_MARKER_FIELDS = [
  "schemaVersion",
  "algorithm",
  "issuer",
  "keyId",
  "nonce",
  "runId",
  "commit",
  "fixtureDigest",
  "trustDigest",
  "admissionDigest",
  "signature",
];
const VALIDATED_ROUTE_EVIDENCE = new WeakSet();
const CORE_SPEC_REVISION = `${SYTUI_CORE_CONTRACT_ID}:${SYTUI_CORE_REVISION}`;
const SOURCE_PATHS = Object.freeze({
  terminal: Object.freeze([
    "packages/sytui-host-node/src/capability.ts",
    "packages/sytui-host-node/src/host-node.ts",
    "packages/sytui-host-node/src/platform-adapter.ts",
    "packages/sytui-host-node/src/session.ts",
  ]),
  "bridge-free-pty": Object.freeze([
    "packages/sytui-core/src/accessibility.ts",
    "packages/sytui-core/src/index.ts",
  ]),
  "native-bridge": Object.freeze([
    "packages/sytui-core/src/accessibility-bridge.ts",
    "packages/sytui-host-node/src/accessibility-host.ts",
  ]),
  install: Object.freeze(["scripts/sytui/check-quality.mjs", "scripts/sytui/check-security.mjs"]),
});
const ACCESSIBILITY_RUNNER = "tsx";
const ACCESSIBILITY_RUNNER_PACKAGE = join(ROOT, "node_modules/tsx/package.json");
const ACCESSIBILITY_PROBE_SCRIPT = join(ROOT, "scripts/sytui/release-lab-executor.mjs");
const ACCESSIBILITY_PROBE_ARGUMENT = "--accessibility-probe";
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}
function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${label} must be a non-empty string`);
  return value;
}
function requireSha256(value, label) {
  const digest = requireString(value, label);
  if (!SHA256_PATTERN.test(digest)) throw new Error(`${label} must be a SHA-256 digest`);
  return digest;
}
function requireArray(value, label) {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error(`${label} must be a non-empty array`);
  return value;
}
function requireDate(value, label) {
  const date = requireString(value, label);
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))
    throw new Error(`${label} must be an ISO calendar date`);
  return date;
}
function requireExactKeys(value, keys, label) {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`${label} has unknown field ${key}`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`${label}.${key} is required`);
  }
}
function requireScenarioRequirements(value, label) {
  const requirements = requireArray(value, label).map((name, index) =>
    requireString(name, `${label}[${index}]`),
  );
  if (new Set(requirements).size !== requirements.length)
    throw new Error(`${label} has duplicate scenario names`);
  if (requirements.some((name) => !ROUTE_SCENARIO_NAME_SET.has(name)))
    throw new Error(`${label} has an unsupported scenario`);
  return requirements;
}
function requireStatus(value, label) {
  const status = requireString(value, label);
  if (!STATUSES.has(status)) throw new Error(`${label} has unsupported status ${status}`);
  return status;
}
function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}
export function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}
function digestJson(value) {
  return sha256Text(canonicalize(value));
}
function readJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing at ${path}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `${label} is malformed: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
}
function immutableTrustFile(path) {
  const resolved = resolve(path);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink()) throw new Error("route control-plane file must not be a symlink");
  if (!stat.isFile()) throw new Error("route trust anchor is not a regular file");
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new Error("route trust anchor is writable by another account");
  }
  const bytes = readFileSync(resolved);
  return { resolved, bytes, value: JSON.parse(bytes.toString("utf8")) };
}
function secureExternalControlPlaneDirectory(path) {
  const resolved = requireExternalControlPlanePath(path, "route admission consumer ledger");
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("route admission consumer ledger must be a regular directory");
  }
  if (process.platform !== "win32") {
    if ((stat.mode & 0o022) !== 0) {
      throw new Error("route admission consumer ledger is writable by another account");
    }
    if (typeof process.getuid === "function" && stat.uid === process.getuid()) {
      throw new Error("route admission consumer ledger must be owned by an external principal");
    }
  }
  return resolved;
}
function secureExternalControlPlaneFile(path, label) {
  const resolved = requireExternalControlPlanePath(path, label);
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} must be a regular file`);
  }
  if (process.platform !== "win32") {
    if ((stat.mode & 0o022) !== 0) {
      throw new Error(`${label} is writable by another account`);
    }
    if (typeof process.getuid === "function" && stat.uid === process.getuid()) {
      throw new Error(`${label} must be owned by an external principal`);
    }
  }
  return resolved;
}
function trustedStateRoot() {
  const configured = process.env.SYPI_CODING_AGENT_DIR?.trim();
  if (configured === undefined || configured.length === 0) return join(homedir(), ".sypi");
  if (configured === "~") return homedir();
  if (configured.startsWith("~/")) return join(homedir(), configured.slice(2));
  return resolve(configured);
}
export function routeAdmissionNonceDirectory() {
  return join(trustedStateRoot(), "control-plane", "route-admission-nonces");
}
function requireExternalControlPlanePath(path, label) {
  const resolved = resolve(path);
  if (resolved === ROOT || resolved.startsWith(`${ROOT}${sep}`)) {
    throw new Error(`${label} must be provisioned outside the repository`);
  }
  return resolved;
}
function routeAttestationPayload(attestation) {
  return canonicalize(
    Object.fromEntries(
      ROUTE_ATTESTATION_FIELDS.filter((field) => field !== "signature").map((field) => [
        field,
        attestation[field],
      ]),
    ),
  );
}
function routeRegistryPayload(registry) {
  return Object.fromEntries(
    Object.keys(registry)
      .filter((field) => field !== "signature")
      .map((field) => [field, registry[field]]),
  );
}
function routeAdmissionPayload(admission) {
  return canonicalize(
    Object.fromEntries(
      ROUTE_ADMISSION_FIELDS.filter((field) => field !== "signature").map((field) => [
        field,
        admission[field],
      ]),
    ),
  );
}
function routeAdmissionMarkerPayload(marker) {
  return canonicalize(
    Object.fromEntries(
      ROUTE_ADMISSION_MARKER_FIELDS.filter((field) => field !== "signature").map((field) => [
        field,
        marker[field],
      ]),
    ),
  );
}
function routeAdmissionConsumeResponsePayload(response) {
  return canonicalize(
    Object.fromEntries(
      ROUTE_ADMISSION_CONSUME_RESPONSE_FIELDS.filter((field) => field !== "signature").map(
        (field) => [field, response[field]],
      ),
    ),
  );
}
export function routeReceiptDigest(receipt) {
  return digestJson(receipt);
}
export function routeAttestationDigest(attestation) {
  return digestJson(attestation);
}
export function routeProbeDigest(probe) {
  return digestJson(probe);
}
export function routeSourceDigest(source) {
  return digestJson(source);
}
function currentCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error !== undefined || result.status !== 0) return null;
  const commit = result.stdout.trim();
  return COMMIT_PATTERN.test(commit) ? commit : null;
}
function verifyRouteTrustRegistry(path, expectedDigest) {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("route evidence requires a controlled trust registry path");
  }
  if (typeof expectedDigest !== "string" || !SHA256_PATTERN.test(expectedDigest)) {
    throw new Error("route evidence requires a pinned trust registry digest");
  }
  const trustFile = immutableTrustFile(requireExternalControlPlanePath(path, "route trust anchor"));
  const actualDigest = sha256Text(trustFile.bytes);
  if (actualDigest !== expectedDigest) {
    throw new Error("route trust anchor digest does not match its pin");
  }
  const registry = requireRecord(trustFile.value, "route trust registry");
  requireExactKeys(
    registry,
    ["schemaVersion", "issuer", "keyId", "keys", "signature"],
    "route trust registry",
  );
  if (registry.schemaVersion !== 1 || registry.issuer !== ROUTE_TRUSTED_ISSUER) {
    throw new Error("route trust registry schema or issuer is invalid");
  }
  if (registry.keyId !== ROUTE_CONTROL_PLANE_ROOT_KEY_ID) {
    throw new Error("route trust registry root key id is not approved");
  }
  const signature = requireString(registry.signature, "route trust registry.signature");
  if (!ROUTE_SIGNATURE_PATTERN.test(signature)) {
    throw new Error("route trust registry signature is malformed");
  }
  let rootVerified = false;
  try {
    rootVerified = verify(
      null,
      Buffer.from(canonicalize(routeRegistryPayload(registry))),
      createPublicKey(ROUTE_CONTROL_PLANE_ROOT_PUBLIC_KEY),
      Buffer.from(signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `route trust registry root signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!rootVerified) throw new Error("route trust registry root signature is invalid");
  const keys = requireRecord(registry.keys, "route trust registry.keys");
  const trusted = new Map();
  for (const [keyId, value] of Object.entries(keys)) {
    const key = requireRecord(value, `route trust registry key ${keyId}`);
    requireExactKeys(key, ["workerId", "publicKey"], `route trust registry key ${keyId}`);
    const workerId = requireString(key.workerId, `route trust registry key ${keyId}.workerId`);
    const publicKey = requireString(key.publicKey, `route trust registry key ${keyId}.publicKey`);
    try {
      const keyObject = createPublicKey(publicKey);
      if (keyObject.asymmetricKeyType !== "ed25519") {
        throw new Error("public key is not Ed25519");
      }
    } catch (error) {
      throw new Error(
        `route trust registry key ${keyId}.publicKey is invalid: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    trusted.set(keyId, { workerId, publicKey });
  }
  if (trusted.size === 0) throw new Error("route trust registry has no worker keys");
  return {
    keys: trusted,
    digest: actualDigest,
    anchorDigest: sha256Text(canonicalize(routeRegistryPayload(registry))),
    rootKeyId: ROUTE_CONTROL_PLANE_ROOT_KEY_ID,
    rootDigest: ROUTE_CONTROL_PLANE_ROOT_DIGEST,
    path: trustFile.resolved,
  };
}
export function verifyRouteAdmissionMarker(
  path,
  expectedCommit,
  fixtureDigest,
  trustDigest,
  admissionDigest,
) {
  if (typeof path !== "string" || path.length === 0) {
    throw new Error("route evidence requires a controlled run marker path");
  }
  const markerFile = immutableTrustFile(
    requireExternalControlPlanePath(path, "route control-plane run marker"),
  );
  const actualDigest = sha256Text(markerFile.bytes);
  const marker = requireRecord(markerFile.value, "route control-plane run marker");
  requireExactKeys(marker, ROUTE_ADMISSION_MARKER_FIELDS, "route control-plane run marker");
  if (marker.schemaVersion !== 1 || marker.algorithm !== "ed25519") {
    throw new Error("route control-plane run marker schema or algorithm is invalid");
  }
  if (marker.issuer !== ROUTE_ADMISSION_MARKER_ISSUER) {
    throw new Error("route control-plane run marker issuer is untrusted");
  }
  if (marker.keyId !== ROUTE_CONTROL_PLANE_ROOT_KEY_ID) {
    throw new Error("route control-plane run marker root key id is not approved");
  }
  const nonce = requireString(marker.nonce, "route control-plane run marker.nonce");
  if (!NONCE_PATTERN.test(nonce)) {
    throw new Error("route control-plane run marker nonce is malformed");
  }
  const runId = requireString(marker.runId, "route control-plane run marker.runId");
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error("route control-plane run marker run identity is malformed");
  }
  if (marker.commit !== expectedCommit) {
    throw new Error("route control-plane run marker commit is stale");
  }
  if (marker.fixtureDigest !== fixtureDigest) {
    throw new Error("route control-plane run marker fixture digest is stale");
  }
  if (marker.trustDigest !== trustDigest) {
    throw new Error("route control-plane run marker trust digest is stale");
  }
  if (marker.admissionDigest !== admissionDigest) {
    throw new Error("route control-plane run marker admission digest is stale");
  }
  const signature = requireString(marker.signature, "route control-plane run marker.signature");
  if (!ROUTE_SIGNATURE_PATTERN.test(signature)) {
    throw new Error("route control-plane run marker signature is malformed");
  }
  let signatureValid = false;
  try {
    signatureValid = verify(
      null,
      Buffer.from(routeAdmissionMarkerPayload(marker)),
      createPublicKey(ROUTE_CONTROL_PLANE_ROOT_PUBLIC_KEY),
      Buffer.from(signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `route control-plane run marker signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!signatureValid) throw new Error("route control-plane run marker signature is invalid");
  return {
    ...marker,
    digest: actualDigest,
    path: markerFile.resolved,
    runId,
  };
}
function routeAdmissionConsumptionKey(marker) {
  return digestJson({
    schemaVersion: 1,
    keyId: marker.keyId,
    nonce: marker.nonce,
  });
}
function secureExternalConsumerCommand(path) {
  const resolved = requireExternalControlPlanePath(path, "route admission consumer service");
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error("route admission consumer service must be a regular file");
  }
  if (process.platform !== "win32") {
    if ((stat.mode & 0o022) !== 0) {
      throw new Error("route admission consumer service is writable by another account");
    }
    if (typeof process.getuid === "function" && stat.uid === process.getuid()) {
      throw new Error("route admission consumer service must be owned by an external principal");
    }
  }
  return resolved;
}
export function consumeRouteAdmissionMarker(marker, ledgerDirectory, admission, routeEvidence) {
  const ledger = secureExternalControlPlaneDirectory(ledgerDirectory);
  const markerPath = resolve(marker.path);
  const admissionPath = resolve(admission.path);
  if (dirname(markerPath) !== ledger || dirname(admissionPath) !== ledger) {
    throw new Error("route control-plane inputs must be provisioned by the external consumer");
  }
  if (basename(markerPath) !== `${marker.runId}.route-admission-marker.json`) {
    throw new Error("route control-plane run marker path is not the provisioned run path");
  }
  if (basename(admissionPath) !== `${admission.runId}.route-admission.json`) {
    throw new Error("route control-plane admission path is not the provisioned run path");
  }
  const command = process.env[ROUTE_ADMISSION_CONSUMER_COMMAND_ENV];
  if (typeof command !== "string" || command.trim().length === 0) {
    throw new Error("route control-plane consumer service is not provisioned");
  }
  const consumerCommand = secureExternalConsumerCommand(command);
  const currentMarker = immutableTrustFile(marker.path);
  const currentDigest = sha256Text(currentMarker.bytes);
  if (currentDigest !== marker.digest) {
    throw new Error("route control-plane run marker changed before consumption");
  }
  const identity = routeAdmissionConsumptionKey(marker);
  if (!Array.isArray(routeEvidence) || routeEvidence.length === 0) {
    throw new Error("route control-plane consumer requires validated route evidence");
  }
  const challenge = randomBytes(32).toString("base64url");
  const request = {
    schemaVersion: 1,
    operation: "consume-route-admission",
    challenge,
    identity,
    nonce: marker.nonce,
    runId: marker.runId,
    markerDigest: marker.digest,
    admissionDigest: admission.digest,
    evidenceDigest: digestJson(routeEvidence),
    targetIds: routeEvidence.map((candidate) => candidate.targetId),
  };
  const responsePathValue = process.env[ROUTE_ADMISSION_CONSUME_RESPONSE_ENV];
  const responsePath =
    responsePathValue === undefined
      ? null
      : requireExternalControlPlanePath(responsePathValue, "route admission consume response");
  if (responsePath !== null && dirname(responsePath) !== ledger) {
    throw new Error("route admission consume response must be provisioned in the consumer ledger");
  }
  if (
    responsePath !== null &&
    basename(responsePath) !== `${marker.runId}.route-admission-consume.json`
  ) {
    throw new Error("route admission consume response path is not the provisioned run path");
  }
  const result = spawnSync(consumerCommand, [], {
    cwd: ROOT,
    encoding: "utf8",
    env: minimalEnvironment(),
    input: `${JSON.stringify(request)}\n`,
    maxBuffer: 1_048_576,
    timeout: 30_000,
  });
  if (result.error !== undefined || result.status !== 0) {
    const detail =
      result.error?.message ??
      (result.status === null ? `signal ${result.signal}` : `exit status ${result.status}`);
    throw new Error(`route control-plane consumer service failed: ${detail}`);
  }
  if (responsePath !== null)
    secureExternalControlPlaneFile(responsePath, "route admission consume response");
  let responseValue;
  try {
    const responseText =
      responsePath === null ? result.stdout.trim() : readFileSync(responsePath, "utf8").trim();
    if (responseText.length === 0) throw new Error("consumer response is empty");
    responseValue = JSON.parse(responseText);
  } catch (error) {
    throw new Error(
      `route control-plane consumer response is malformed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const response = requireRecord(responseValue, "route control-plane consumer response");
  requireExactKeys(
    response,
    ROUTE_ADMISSION_CONSUME_RESPONSE_FIELDS,
    "route control-plane consumer response",
  );
  if (response.schemaVersion !== 1 || response.algorithm !== "ed25519") {
    throw new Error("route control-plane consumer response schema or algorithm is invalid");
  }
  if (response.issuer !== ROUTE_ADMISSION_CONSUMER_ISSUER) {
    throw new Error("route control-plane consumer response issuer is untrusted");
  }
  if (response.keyId !== ROUTE_ADMISSION_CONSUMER_KEY_ID) {
    throw new Error("route control-plane consumer response key id is untrusted");
  }
  for (const [field, expected] of [
    ["challenge", request.challenge],
    ["nonce", marker.nonce],
    ["runId", marker.runId],
    ["markerDigest", marker.digest],
    ["admissionDigest", admission.digest],
    ["evidenceDigest", request.evidenceDigest],
  ]) {
    if (response[field] !== expected) {
      throw new Error(`route control-plane consumer response ${field} binding is invalid`);
    }
  }
  if (response.status !== "consumed") {
    throw new Error("route control-plane consumer did not consume the admission");
  }
  requireString(response.consumedAt, "route control-plane consumer response.consumedAt");
  const signature = requireString(
    response.signature,
    "route control-plane consumer response.signature",
  );
  if (!ROUTE_SIGNATURE_PATTERN.test(signature)) {
    throw new Error("route control-plane consumer response signature is malformed");
  }
  let signatureValid = false;
  try {
    signatureValid = verify(
      null,
      Buffer.from(routeAdmissionConsumeResponsePayload(response)),
      createPublicKey(ROUTE_ADMISSION_CONSUMER_PUBLIC_KEY),
      Buffer.from(signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `route control-plane consumer response signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!signatureValid)
    throw new Error("route control-plane consumer response signature is invalid");
  return response;
}
export function verifyRouteAdmission(path, expectedCommit, fixtureDigest, trustDigest) {
  if (typeof path !== "string" || path.length === 0) return null;
  const admissionFile = immutableTrustFile(
    requireExternalControlPlanePath(path, "route control-plane admission"),
  );
  const actualDigest = sha256Text(admissionFile.bytes);
  const admission = requireRecord(admissionFile.value, "route control-plane admission");
  requireExactKeys(admission, ROUTE_ADMISSION_FIELDS, "route control-plane admission");
  if (admission.schemaVersion !== 1 || admission.algorithm !== "ed25519") {
    throw new Error("route control-plane admission schema or algorithm is invalid");
  }
  if (admission.issuer !== ROUTE_ADMISSION_ISSUER) {
    throw new Error("route control-plane admission issuer is untrusted");
  }
  if (admission.keyId !== ROUTE_CONTROL_PLANE_ROOT_KEY_ID) {
    throw new Error("route control-plane admission root key id is not approved");
  }
  const runId = requireString(admission.runId, "route control-plane admission.runId");
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error("route control-plane admission run identity is malformed");
  }
  if (admission.commit !== expectedCommit) {
    throw new Error("route control-plane admission commit is stale");
  }
  if (admission.fixtureDigest !== fixtureDigest) {
    throw new Error("route control-plane admission fixture digest is stale");
  }
  if (admission.trustDigest !== trustDigest) {
    throw new Error("route control-plane admission trust digest is stale");
  }
  const targets = requireArray(admission.targets, "route control-plane admission.targets");
  const targetIds = new Set();
  targets.forEach((target, index) => {
    requireExactKeys(
      target,
      ROUTE_ADMISSION_TARGET_FIELDS,
      `route control-plane admission.targets[${index}]`,
    );
    ROUTE_ADMISSION_TARGET_FIELDS.forEach((field) =>
      requireString(target[field], `route control-plane admission.targets[${index}].${field}`),
    );
    if (targetIds.has(target.targetId)) {
      throw new Error(
        `route control-plane admission.targets has duplicate targetId ${target.targetId}`,
      );
    }
    targetIds.add(target.targetId);
    for (const field of ["receiptDigest", "attestationDigest", "probeDigest", "sourceDigest"]) {
      if (!SHA256_PATTERN.test(target[field])) {
        throw new Error(
          `route control-plane admission.targets[${index}].${field} must be a SHA-256 digest`,
        );
      }
    }
  });
  const signature = requireString(admission.signature, "route control-plane admission.signature");
  if (!ROUTE_SIGNATURE_PATTERN.test(signature)) {
    throw new Error("route control-plane admission signature is malformed");
  }
  let signatureValid = false;
  try {
    signatureValid = verify(
      null,
      Buffer.from(routeAdmissionPayload(admission)),
      createPublicKey(ROUTE_CONTROL_PLANE_ROOT_PUBLIC_KEY),
      Buffer.from(signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `route control-plane admission signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!signatureValid) throw new Error("route control-plane admission signature is invalid");
  return {
    ...admission,
    digest: actualDigest,
    path: admissionFile.resolved,
    runId,
    targets: new Map(admission.targets.map((target) => [target.targetId, target])),
  };
}
function loadControlledRouteInput(expectedCommit, fixtureDigest) {
  const admissionPath = process.env[ROUTE_ADMISSION_ENV];
  if (typeof admissionPath !== "string") return null;
  const markerPath = process.env[ROUTE_ADMISSION_MARKER_ENV];
  if (typeof markerPath !== "string") return null;
  const consumerCommand = process.env[ROUTE_ADMISSION_CONSUMER_COMMAND_ENV];
  if (typeof consumerCommand !== "string" || consumerCommand.trim().length === 0) return null;
  const trustPath = process.env[ROUTE_TRUST_ENV];
  const trustDigest = process.env[ROUTE_TRUST_DIGEST_ENV];
  if (typeof trustPath !== "string" || typeof trustDigest !== "string") return null;
  const nonceDirectory = routeAdmissionNonceDirectory();
  if (!existsSync(nonceDirectory)) return null;
  const ledger = secureExternalControlPlaneDirectory(nonceDirectory);
  const markerResolved = resolve(markerPath);
  const admissionResolved = resolve(admissionPath);
  if (dirname(markerResolved) !== ledger || dirname(admissionResolved) !== ledger) {
    throw new Error("route control-plane admission files must be in the nonce ledger directory");
  }
  const trust = verifyRouteTrustRegistry(trustPath, trustDigest);
  const admission = verifyRouteAdmission(
    admissionPath,
    expectedCommit,
    fixtureDigest,
    trust.digest,
  );
  if (admission === null) return null;
  const marker = verifyRouteAdmissionMarker(
    markerPath,
    expectedCommit,
    fixtureDigest,
    trust.digest,
    admission.digest,
  );
  if (marker.runId !== admission.runId) {
    throw new Error("route control-plane admission run identity is stale");
  }
  if (basename(marker.path) !== `${marker.runId}.route-admission-marker.json`) {
    throw new Error("route control-plane run marker path is not the provisioned run path");
  }
  if (basename(admission.path) !== `${admission.runId}.route-admission.json`) {
    throw new Error("route control-plane admission path is not the provisioned run path");
  }
  return { trust, admission, marker, ledger };
}
function validateRouteScenarios(attestation, requirements, label) {
  const results = requireRecord(attestation.scenarioResults, `${label}.scenarioResults`);
  const digests = requireRecord(attestation.scenarioDigests, `${label}.scenarioDigests`);
  requireExactKeys(results, requirements, `${label}.scenarioResults`);
  requireExactKeys(digests, requirements, `${label}.scenarioDigests`);
  for (const name of requirements) {
    if (results[name] !== "passed") throw new Error(`${label} scenario ${name} did not pass`);
    requireSha256(digests[name], `${label}.scenarioDigests.${name}`);
  }
}
function requireUniqueIds(values, label) {
  const ids = new Set();
  values.forEach((value, index) => {
    const id = requireString(value.id, `${label}[${index}].id`);
    if (ids.has(id)) throw new Error(`${label} has duplicate id ${id}`);
    ids.add(id);
  });
  return ids;
}
function validateOracle(oracle, item, index) {
  const value = requireRecord(oracle, `release case ${index}.oracle`);
  const status = requireStatus(value.status, `release case ${item.id}.oracle.status`);
  if (item.matrix === "terminal") {
    requireExactKeys(
      value,
      ["status", "routeObserved", "ptyObserved", "physicalClaim"],
      `oracle ${item.id}`,
    );
    if (status !== "conditional") {
      throw new Error(`physical route oracle ${item.id} must remain conditional`);
    }
    if (
      value.routeObserved !== false ||
      value.ptyObserved !== false ||
      value.physicalClaim !== false
    ) {
      throw new Error(`physical route oracle ${item.id} must not claim a route`);
    }
    return value;
  }
  if (item.kind === "bridge-free-pty") {
    requireExactKeys(
      value,
      ["status", "bridgeUsed", "nativeClaim", "focusedNodeId"],
      `oracle ${item.id}`,
    );
    if (status !== "passed" || value.bridgeUsed !== false || value.nativeClaim !== false) {
      throw new Error(`bridge-free PTY oracle ${item.id} must pass without a native claim`);
    }
    requireString(value.focusedNodeId, `oracle ${item.id}.focusedNodeId`);
    return value;
  }
  if (item.kind === "native-bridge") {
    requireExactKeys(value, ["status", "bridgeUsed", "nativeClaim"], `oracle ${item.id}`);
    if (status !== "unavailable" || value.bridgeUsed !== false || value.nativeClaim !== false) {
      throw new Error(`native bridge oracle ${item.id} must fail closed as unavailable`);
    }
    return value;
  }
  if (item.kind === "upgrade-recovery" || item.kind === "packed-install") {
    requireExactKeys(value, ["status", "supported"], `oracle ${item.id}`);
    if (status !== "unavailable" || value.supported !== false) {
      throw new Error(`release capability oracle ${item.id} must remain unavailable`);
    }
    return value;
  }
  if (item.kind === "manifest-audit") {
    requireExactKeys(
      value,
      ["status", "securityPass", "qualityPass", "lifecycleHooks", "externalDependencies"],
      `oracle ${item.id}`,
    );
    if (
      status !== "passed" ||
      value.securityPass !== true ||
      value.qualityPass !== true ||
      value.lifecycleHooks !== 0 ||
      !Number.isInteger(value.externalDependencies) ||
      value.externalDependencies < 0
    ) {
      throw new Error(
        `install audit oracle ${item.id} does not describe the declared offline dependency policy`,
      );
    }
    return value;
  }
  requireExactKeys(
    value,
    ["status", "rejected", "securityRule", "qualityRule"],
    `oracle ${item.id}`,
  );
  if (
    status !== "passed" ||
    value.rejected !== true ||
    value.securityRule !== "SYTUI-INSTALL-HOOK" ||
    value.qualityRule !== "SYTUI-INSTALL-HOOK"
  ) {
    throw new Error(`install negative oracle ${item.id} does not require checker rejection`);
  }
  return value;
}
function validateCase(item, index) {
  const value = requireRecord(item, `release case ${index}`);
  const id = requireString(value.id, `release case ${index}.id`);
  const matrix = requireString(value.matrix, `release case ${id}.matrix`);
  if (!MATRICES.has(matrix)) throw new Error(`release case ${id} has unsupported matrix ${matrix}`);
  const kind = requireString(value.kind, `release case ${id}.kind`);
  if (!CASE_KINDS.get(matrix)?.has(kind)) {
    throw new Error(`release case ${id} has unsupported kind ${kind}`);
  }
  const boundary = requireString(value.boundary, `release case ${id}.boundary`);
  const coverage = requireString(value.coverage, `release case ${id}.coverage`);
  const nextCommand = requireString(value.nextCommand, `release case ${id}.nextCommand`);
  if (matrix === "terminal") {
    requireExactKeys(
      value,
      [
        "id",
        "matrix",
        "kind",
        "boundary",
        "coverage",
        "platform",
        "architecture",
        "route",
        "scenarioRequirements",
        "oracle",
        "nextCommand",
      ],
      `release case ${id}`,
    );
    const platform = requireString(value.platform, `release case ${id}.platform`);
    if (!PLATFORM_PATTERN.test(platform))
      throw new Error(`release case ${id} has invalid platform`);
    const architecture = requireString(value.architecture, `release case ${id}.architecture`);
    if (!ARCHITECTURES.has(architecture)) {
      throw new Error(`release case ${id} has invalid architecture ${architecture}`);
    }
    requireString(value.route, `release case ${id}.route`);
    const scenarioRequirements = requireScenarioRequirements(
      value.scenarioRequirements,
      `release case ${id}.scenarioRequirements`,
    );
    if (scenarioRequirements.length !== ROUTE_SCENARIO_NAMES.length) {
      throw new Error(`release case ${id} must require every route scenario`);
    }
  } else {
    requireExactKeys(
      value,
      ["id", "matrix", "kind", "boundary", "coverage", "oracle", "nextCommand"],
      `release case ${id}`,
    );
  }
  if (!REQUIRED_COVERAGE.has(coverage)) {
    throw new Error(`release case ${id} has unsupported coverage ${coverage}`);
  }
  validateOracle(value.oracle, value, index);
  return Object.freeze({ ...value, boundary, coverage, nextCommand });
}
export function validateReleaseLabCases(input) {
  const cases = requireRecord(input, "release lab cases");
  requireExactKeys(
    cases,
    ["schemaVersion", "ticket", "contractRevision", "testDate", "executionPolicy", "cases"],
    "release lab cases",
  );
  if (cases.schemaVersion !== 1) throw new Error("release lab cases schemaVersion must be 1");
  if (cases.ticket !== "P4-02") throw new Error("release lab cases ticket must be P4-02");
  requireString(cases.contractRevision, "release lab cases contractRevision");
  requireDate(cases.testDate, "release lab cases testDate");
  const policy = requireRecord(cases.executionPolicy, "release lab executionPolicy");
  requireExactKeys(policy, ["network", "credentials", "installHooks"], "executionPolicy");
  if (policy.network !== false || policy.credentials !== false || policy.installHooks !== false) {
    throw new Error(
      "release lab execution policy must be credentialless, networkless, and hookless",
    );
  }
  const entries = requireArray(cases.cases, "release lab cases cases");
  if (entries.length > MAX_CASES) throw new Error(`release lab cases cases exceeds ${MAX_CASES}`);
  requireUniqueIds(entries, "release lab cases cases");
  const validated = entries.map(validateCase);
  const coverage = new Set(validated.map((item) => item.coverage));
  for (const required of REQUIRED_COVERAGE) {
    if (!coverage.has(required)) {
      throw new Error(`release lab cases are missing required coverage ${required}`);
    }
  }
  if (!validated.some((item) => item.matrix === "terminal")) {
    throw new Error("release lab cases must include a terminal matrix");
  }
  if (!validated.some((item) => item.matrix === "accessibility")) {
    throw new Error("release lab cases must include an accessibility matrix");
  }
  if (!validated.some((item) => item.matrix === "install")) {
    throw new Error("release lab cases must include an install matrix");
  }
  return Object.freeze({
    schemaVersion: 1,
    ticket: cases.ticket,
    contractRevision: cases.contractRevision,
    testDate: cases.testDate,
    executionPolicy: Object.freeze({ ...policy }),
    cases: Object.freeze(validated),
  });
}
export function loadReleaseLabCases(options = {}) {
  const casesPath = options.casesPath ?? RELEASE_LAB_CASES_PATH;
  const cases = readJson(casesPath, "release lab cases");
  return {
    cases,
    casesPath,
    fixtureDigest: digestJson(cases),
  };
}
function sourcePathsFor(item) {
  if (item.matrix === "terminal") return SOURCE_PATHS.terminal;
  return SOURCE_PATHS[item.kind] ?? SOURCE_PATHS.install;
}
function fileDigest(path) {
  if (!existsSync(path)) return null;
  return sha256Text(readFileSync(path));
}
function implementationEvidence(item) {
  const sources = sourcePathsFor(item).map((path) => ({
    path,
    sha256: fileDigest(join(ROOT, path)),
  }));
  return {
    sources,
    missingSources: sources.filter((source) => source.sha256 === null).map((source) => source.path),
    implementationDigest: digestJson(sources),
  };
}
function commandEvidence(command) {
  return {
    command,
    commandDigest: digestJson(command),
  };
}
function baseEvidence(item, fixtureDigest, policy, routeEvidence = null) {
  const implementation = implementationEvidence(item);
  return {
    fixtureDigest,
    caseDigest: digestJson(item),
    oracleDigest: digestJson(item.oracle),
    implementationDigest: implementation.implementationDigest,
    implementationSources: implementation.sources,
    missingSources: implementation.missingSources,
    policyDigest: digestJson(policy),
    routeEvidenceDigest: routeEvidence === null ? null : digestJson(routeEvidence),
  };
}
function blocker(item, reason) {
  return {
    id: `release-case:${item.id}`,
    caseId: item.id,
    reason,
    nextCommand: item.nextCommand,
  };
}
function compareOracle(oracle, observed) {
  return Object.entries(oracle).every(([key, value]) => observed[key] === value);
}
function finalizeCase(item, evidence, observed, reason, command = null, oracle = item.oracle) {
  const matchesOracle = compareOracle(oracle, observed);
  const boundEvidence = { ...evidence, oracleDigest: digestJson(oracle) };
  const execution = {
    status: observed.status,
    reason,
    command: command?.command ?? null,
    commandDigest: command?.commandDigest ?? digestJson([]),
    implementationDigest: boundEvidence.implementationDigest,
    implementationSources: boundEvidence.implementationSources,
  };
  const executionDigest = digestJson({ execution, observed, oracle });
  const completeEvidence = {
    ...boundEvidence,
    command: execution.command,
    commandDigest: execution.commandDigest,
    executionDigest,
  };
  const needsBlocker = observed.status !== "passed" || !matchesOracle;
  return {
    id: item.id,
    matrix: item.matrix,
    kind: item.kind,
    boundary: item.boundary,
    coverage: item.coverage,
    platform: item.platform ?? null,
    architecture: item.architecture ?? null,
    route: item.route ?? null,
    status: observed.status,
    oracle,
    observed,
    match: matchesOracle,
    reason,
    nextCommand: observed.status === "passed" && matchesOracle ? "none" : item.nextCommand,
    blocker: needsBlocker ? blocker(item, reason) : null,
    evidence: completeEvidence,
    evidenceDigest: digestJson(completeEvidence),
  };
}
function executePhysicalRoute(item, fixtureDigest, policy, routeEvidence = []) {
  const evidence = baseEvidence(item, fixtureDigest, policy, routeEvidence);
  const admitted =
    item.kind === "physical-route" &&
    routeEvidence.some(
      (candidate) =>
        isRecord(candidate) &&
        VALIDATED_ROUTE_EVIDENCE.has(candidate) &&
        candidate.status === "available" &&
        candidate.platform === item.platform &&
        candidate.architecture === item.architecture &&
        candidate.route === item.route,
    );
  const observed = {
    status: admitted
      ? "passed"
      : evidence.missingSources.length === 0
        ? "conditional"
        : "unavailable",
    routeObserved: admitted,
    ptyObserved: admitted,
    physicalClaim: admitted,
    coverage: item.coverage,
    coverageObserved: admitted,
    capabilityDisabled: !admitted,
    observation: admitted ? "verified" : "skipped",
  };
  const reason = admitted
    ? "authenticated Tier B route evidence was bound to this release cell"
    : evidence.missingSources.length === 0
      ? "physical route evidence is unavailable in a credentialless local execution"
      : `route boundary source is missing: ${evidence.missingSources.join(", ")}`;
  const oracle = admitted
    ? {
        ...item.oracle,
        status: "passed",
        routeObserved: true,
        ptyObserved: true,
        physicalClaim: true,
      }
    : item.oracle;
  return finalizeCase(item, evidence, observed, reason, null, oracle);
}
function validateRouteEvidence(value, options, fixtureDigest, testDate, requirementsByTarget) {
  if (!Array.isArray(value)) throw new Error("release lab route evidence must be an array");
  if (value.length === 0) return [];
  const expectedCommit = currentCommit();
  if (expectedCommit === null) {
    throw new Error("route evidence requires the checked-out Git commit");
  }
  if (!SHA256_PATTERN.test(fixtureDigest)) {
    throw new Error("route evidence requires a valid local fixture digest");
  }
  const controlled = loadControlledRouteInput(expectedCommit, fixtureDigest);
  if (controlled === null) return [];
  const { admission, marker, ledger, trust } = controlled;
  const expectedSpecRevision = options.expectedSpecRevision ?? CORE_SPEC_REVISION;
  const validated = value.map((candidate, index) => {
    const evidence = requireRecord(candidate, `release lab route evidence ${index}`);
    requireExactKeys(
      evidence,
      ["targetId", "platform", "architecture", "route", "status", "receipt"],
      `release lab route evidence ${index}`,
    );
    const targetId = requireString(
      evidence.targetId,
      `release lab route evidence ${index}.targetId`,
    );
    const platform = requireString(
      evidence.platform,
      `release lab route evidence ${index}.platform`,
    );
    const architecture = requireString(
      evidence.architecture,
      `release lab route evidence ${index}.architecture`,
    );
    const route = requireString(evidence.route, `release lab route evidence ${index}.route`);
    if (evidence.status !== "available") {
      throw new Error(`release lab route evidence ${index} is not an admitted target`);
    }
    const receipt = requireRecord(evidence.receipt, `release lab route evidence ${index}.receipt`);
    requireExactKeys(receipt, ROUTE_RECEIPT_FIELDS, `release lab route evidence ${index}.receipt`);
    if (receipt.schemaVersion !== 1 || receipt.ticket !== "P4-02") {
      throw new Error(`release lab route evidence ${index} receipt schema or ticket is invalid`);
    }
    for (const [field, expected] of [
      ["targetId", targetId],
      ["platform", platform],
      ["architecture", architecture],
      ["route", route],
    ]) {
      if (receipt[field] !== expected) {
        throw new Error(`release lab route evidence ${index} receipt ${field} binding is invalid`);
      }
    }
    requireString(receipt.jobId, `release lab route evidence ${index}.receipt.jobId`);
    requireString(receipt.workerId, `release lab route evidence ${index}.receipt.workerId`);
    requireString(receipt.receiptId, `release lab route evidence ${index}.receipt.receiptId`);
    requireDate(receipt.observedAt, `release lab route evidence ${index}.receipt.observedAt`);
    if (receipt.observedAt !== testDate) {
      throw new Error(`release lab route evidence ${index} receipt observation is stale`);
    }
    const attestation = requireRecord(
      receipt.attestation,
      `release lab route evidence ${index}.receipt.attestation`,
    );
    requireExactKeys(
      attestation,
      ROUTE_ATTESTATION_FIELDS,
      `release lab route evidence ${index}.receipt.attestation`,
    );
    if (attestation.schemaVersion !== 1 || attestation.algorithm !== "ed25519") {
      throw new Error(`release lab route evidence ${index} attestation algorithm is unsupported`);
    }
    if (attestation.issuer !== ROUTE_TRUSTED_ISSUER) {
      throw new Error(`release lab route evidence ${index} attestation issuer is untrusted`);
    }
    for (const [field, expected] of [
      ["workerId", receipt.workerId],
      ["targetId", receipt.targetId],
      ["jobId", receipt.jobId],
      ["platform", receipt.platform],
      ["architecture", receipt.architecture],
      ["route", receipt.route],
      ["receiptId", receipt.receiptId],
      ["observedAt", receipt.observedAt],
      ["source", receipt.source],
    ]) {
      if (attestation[field] !== expected) {
        throw new Error(`release lab route evidence ${index} attestation binding is invalid`);
      }
    }
    if (attestation.commit !== expectedCommit) {
      throw new Error(`release lab route evidence ${index} attestation commit is stale`);
    }
    if (attestation.specRevision !== expectedSpecRevision) {
      throw new Error(`release lab route evidence ${index} attestation spec revision is stale`);
    }
    if (attestation.fixtureDigest !== fixtureDigest) {
      throw new Error(`release lab route evidence ${index} attestation fixture digest is stale`);
    }
    const scenarioRequirements = requirementsByTarget.get(targetId);
    if (scenarioRequirements === undefined) {
      throw new Error(
        `release lab route evidence ${index} target is absent from the release matrix`,
      );
    }
    validateRouteScenarios(
      attestation,
      scenarioRequirements,
      `release lab route evidence ${index}.receipt.attestation`,
    );
    const probe = requireRecord(
      attestation.probe,
      `release lab route evidence ${index}.receipt.attestation.probe`,
    );
    requireExactKeys(
      probe,
      ROUTE_PROBE_FIELDS,
      `release lab route evidence ${index}.receipt.attestation.probe`,
    );
    for (const field of ROUTE_PROBE_FIELDS) {
      if (typeof probe[field] !== "boolean") {
        throw new Error(`release lab route evidence ${index} probe ${field} is invalid`);
      }
    }
    if (probe.routeObserved !== true || probe.ptyObserved !== true) {
      throw new Error(`release lab route evidence ${index} did not observe a PTY route`);
    }
    const multiplexer = new Set(["tmux", "zellij", "screen"]).has(route);
    if (
      probe.conptyObserved !== (route === "conpty") ||
      probe.multiplexerObserved !== multiplexer
    ) {
      throw new Error(`release lab route evidence ${index} probe route binding is invalid`);
    }
    const signature = requireString(
      attestation.signature,
      `release lab route evidence ${index}.signature`,
    );
    if (!ROUTE_SIGNATURE_PATTERN.test(signature)) {
      throw new Error(`release lab route evidence ${index} attestation signature is malformed`);
    }
    const admissionTarget = admission.targets.get(targetId);
    if (admissionTarget === undefined) {
      throw new Error(
        `release lab route evidence ${index} target is absent from control-plane admission`,
      );
    }
    const expectedReceiptDigest = routeReceiptDigest(receipt);
    const expectedAttestationDigest = routeAttestationDigest(attestation);
    const expectedProbeDigest = routeProbeDigest(probe);
    const expectedSourceDigest = routeSourceDigest(receipt.source);
    for (const [field, expected] of [
      ["receiptDigest", expectedReceiptDigest],
      ["attestationDigest", expectedAttestationDigest],
      ["probeDigest", expectedProbeDigest],
      ["sourceDigest", expectedSourceDigest],
    ]) {
      if (admissionTarget[field] !== expected) {
        throw new Error(
          `release lab route evidence ${index} control-plane ${field} binding is invalid`,
        );
      }
    }
    for (const [field, expected] of [
      ["targetId", targetId],
      ["jobId", receipt.jobId],
      ["platform", platform],
      ["architecture", architecture],
      ["route", route],
      ["workerId", receipt.workerId],
      ["receiptId", receipt.receiptId],
      ["observedAt", receipt.observedAt],
    ]) {
      if (admissionTarget[field] !== expected) {
        throw new Error(
          `release lab route evidence ${index} control-plane target binding is invalid`,
        );
      }
    }
    const trusted = trust.keys.get(attestation.keyId);
    if (trusted === undefined || trusted.workerId !== receipt.workerId) {
      throw new Error(`release lab route evidence ${index} attestation key is not trusted`);
    }
    let signatureValid = false;
    try {
      signatureValid = verify(
        null,
        Buffer.from(routeAttestationPayload(attestation)),
        createPublicKey(trusted.publicKey),
        Buffer.from(signature, "base64url"),
      );
    } catch (error) {
      throw new Error(
        `release lab route evidence ${index} attestation could not be verified: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!signatureValid) {
      throw new Error(`release lab route evidence ${index} attestation signature is invalid`);
    }
    const validatedEvidence = {
      targetId,
      platform,
      architecture,
      route,
      status: "available",
      receipt,
      verification: {
        status: "verified",
        trustDigest: trust.digest,
        trustAnchorDigest: trust.anchorDigest,
        trustRootKeyId: trust.rootKeyId,
        trustRootDigest: trust.rootDigest,
        trustPath: trust.path,
        admissionDigest: admission.digest,
        admissionPath: admission.path,
        admissionRunId: admission.runId,
      },
    };
    VALIDATED_ROUTE_EVIDENCE.add(validatedEvidence);
    return validatedEvidence;
  });
  consumeRouteAdmissionMarker(marker, ledger, admission, validated);
  return validated;
}
function minimalEnvironment() {
  return {
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    HOME: process.env.HOME ?? "/tmp",
    PATH: process.env.PATH ?? "",
    SYPI_OFFLINE: "1",
    TERM: "xterm-256color",
  };
}
function executeBridgeFreeAccessibility(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  const command = [
    "--import",
    ACCESSIBILITY_RUNNER,
    ACCESSIBILITY_PROBE_SCRIPT,
    ACCESSIBILITY_PROBE_ARGUMENT,
  ];
  const commandInfo = commandEvidence([process.execPath, ...command]);
  if (evidence.missingSources.length > 0) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        bridgeUsed: false,
        nativeClaim: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      `accessibility boundary source is missing: ${evidence.missingSources.join(", ")}`,
      commandInfo,
    );
  }
  if (!existsSync(ACCESSIBILITY_RUNNER_PACKAGE)) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        bridgeUsed: false,
        nativeClaim: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      "credentialless TypeScript runner is unavailable",
      commandInfo,
    );
  }
  const result = spawnSync(process.execPath, command, {
    cwd: ROOT,
    encoding: "utf8",
    env: minimalEnvironment(),
    timeout: 30_000,
  });
  const stdout = result.stdout ?? "";
  const lines = stdout
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.length > 0);
  let parsed = null;
  let parseError = null;
  try {
    const last = lines.at(-1);
    if (last !== undefined) parsed = JSON.parse(last);
  } catch (error) {
    parsed = null;
    parseError = error instanceof Error ? error.message : String(error);
  }
  if (
    result.error !== undefined ||
    result.status !== 0 ||
    !isRecord(parsed) ||
    parsed.ok !== true ||
    parsed.focusedNodeId !== "2" ||
    !Array.isArray(parsed.lines) ||
    typeof parsed.semanticHash !== "string" ||
    !SHA256_PATTERN.test(parsed.semanticHash)
  ) {
    const detail =
      result.error?.message ??
      parseError ??
      (result.stderr || "accessibility projection did not produce a valid result").trim();
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        bridgeUsed: false,
        nativeClaim: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      detail,
      commandInfo,
    );
  }
  return finalizeCase(
    item,
    evidence,
    {
      status: "passed",
      bridgeUsed: false,
      nativeClaim: false,
      coverage: item.coverage,
      coverageObserved: true,
      capabilityDisabled: false,
      focusedNodeId: parsed.focusedNodeId,
      lineCount: parsed.lines.length,
      semanticHash: parsed.semanticHash,
    },
    "native-free accessibility projection passed through the production core boundary",
    commandInfo,
  );
}
function executeNativeAccessibility(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  const observed = {
    status: "unavailable",
    bridgeUsed: false,
    nativeClaim: false,
    coverage: item.coverage,
    coverageObserved: false,
    capabilityDisabled: true,
  };
  const reason =
    evidence.missingSources.length === 0
      ? "no cooperating native accessibility host is configured"
      : `native accessibility boundary source is missing: ${evidence.missingSources.join(", ")}`;
  return finalizeCase(item, evidence, observed, reason);
}
function executeUnsupportedInstall(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  return finalizeCase(
    item,
    evidence,
    {
      status: "unavailable",
      supported: false,
      coverage: item.coverage,
      coverageObserved: false,
      capabilityDisabled: true,
    },
    `${item.coverage} verification is not implemented in the credentialless runner`,
  );
}
function countManifestFacts(input) {
  let lifecycleHooks = 0;
  let externalDependencies = 0;
  for (const file of input.packageFiles ?? input.packageManifests ?? []) {
    const manifest = isRecord(file.manifest) ? file.manifest : {};
    const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
    lifecycleHooks += ["preinstall", "install", "postinstall", "prepare"].filter((name) =>
      Object.hasOwn(scripts, name),
    ).length;
    const dependencies = {
      ...(isRecord(manifest.dependencies) ? manifest.dependencies : {}),
      ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
      ...(isRecord(manifest.peerDependencies) ? manifest.peerDependencies : {}),
    };
    externalDependencies += Object.keys(dependencies).filter(
      (name) => !name.startsWith("@sytui/"),
    ).length;
  }
  return { lifecycleHooks, externalDependencies };
}
function cloneWithInstallHook(input) {
  const cloned = structuredClone(input);
  const first = cloned.packageFiles?.[0] ?? cloned.packageManifests?.[0];
  if (!isRecord(first) || !isRecord(first.manifest))
    throw new Error("package manifest is unavailable");
  first.manifest.scripts = { postinstall: "node download.js" };
  return cloned;
}
function executeInstallAudit(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  try {
    const securityInput = collectSecurityInput(ROOT);
    const qualityInput = collectQualityInput(ROOT);
    const security = auditSecurity(securityInput);
    const quality = auditQuality(qualityInput);
    const facts = countManifestFacts(qualityInput);
    const observed = {
      status: security.pass && quality.pass && facts.lifecycleHooks === 0 ? "passed" : "failed",
      securityPass: security.pass,
      qualityPass: quality.pass,
      lifecycleHooks: facts.lifecycleHooks,
      externalDependencies: facts.externalDependencies,
      network: false,
      credentials: false,
      installHooks: facts.lifecycleHooks > 0,
      coverage: item.coverage,
      coverageObserved: true,
      capabilityDisabled: false,
      securityFindingsDigest: digestJson(security.findings),
      qualityFindingsDigest: digestJson(quality.findings),
    };
    const reason =
      observed.status === "passed"
        ? "security and quality install gates passed"
        : "install gate found an offline manifest violation";
    return finalizeCase(item, evidence, observed, reason);
  } catch (error) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        securityPass: false,
        qualityPass: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      `install checker unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
function executeInstallNegative(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  try {
    const securityInput = cloneWithInstallHook(collectSecurityInput(ROOT));
    const qualityInput = cloneWithInstallHook(collectQualityInput(ROOT));
    const security = auditSecurity(securityInput);
    const quality = auditQuality(qualityInput);
    const facts = countManifestFacts(qualityInput);
    const securityFinding = security.findings.find(
      (finding) => finding.rule === "SYTUI-INSTALL-HOOK",
    );
    const qualityFinding = quality.findings.find(
      (finding) => finding.rule === "SYTUI-INSTALL-HOOK",
    );
    const observed = {
      status: securityFinding !== undefined && qualityFinding !== undefined ? "passed" : "failed",
      rejected: securityFinding !== undefined && qualityFinding !== undefined,
      coverage: item.coverage,
      coverageObserved: securityFinding !== undefined && qualityFinding !== undefined,
      capabilityDisabled: securityFinding === undefined || qualityFinding === undefined,
      installHooks: facts.lifecycleHooks > 0,
      securityRule: securityFinding?.rule ?? null,
      qualityRule: qualityFinding?.rule ?? null,
      securityFindingDigest: securityFinding === undefined ? null : digestJson(securityFinding),
      qualityFindingDigest: qualityFinding === undefined ? null : digestJson(qualityFinding),
    };
    const reason =
      observed.status === "passed"
        ? "both production install checkers rejected the injected hook"
        : "an install checker did not reject the injected hook";
    return finalizeCase(item, evidence, observed, reason);
  } catch (error) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        rejected: false,
        securityRule: null,
        qualityRule: null,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      `install checker unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
export function executeReleaseLabCase(item, fixtureDigest, policy, routeEvidence = []) {
  if (item.matrix === "terminal") {
    return executePhysicalRoute(item, fixtureDigest, policy, routeEvidence);
  }
  if (item.kind === "bridge-free-pty")
    return executeBridgeFreeAccessibility(item, fixtureDigest, policy);
  if (item.kind === "native-bridge") return executeNativeAccessibility(item, fixtureDigest, policy);
  if (item.kind === "upgrade-recovery" || item.kind === "packed-install") {
    return executeUnsupportedInstall(item, fixtureDigest, policy);
  }
  if (item.kind === "manifest-audit") return executeInstallAudit(item, fixtureDigest, policy);
  return executeInstallNegative(item, fixtureDigest, policy);
}
function releaseMarkdown(report) {
  const lines = [
    "# P4-02 release lab matrix",
    "",
    `Test date: ${report.testDate}`,
    `Fixture digest: ${report.fixtureDigest}`,
    "",
    "This credentialless, networkless matrix does not turn a host label or installed executable into a physical route claim. Physical rows remain conditional until trusted worker evidence is attached.",
    "",
    "## Cases",
    "",
    "| id | matrix | coverage | boundary | route | status | oracle match | evidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.cases.map(
      (item) =>
        `| ${item.id} | ${item.matrix} | ${item.coverage} | ${item.boundary} | ${item.route ?? "none"} | ${item.status} | ${item.match ? "yes" : "no"} | ${item.evidenceDigest} |`,
    ),
    "",
    "## Claims",
    "",
    `- physical route claims: ${report.claims.physicalRouteClaims}`,
    `- native accessibility claims: ${report.claims.nativeAccessibilityClaims}`,
    `- conditional or unavailable cases: ${report.claims.conditionalCases}`,
    `- blockers: ${report.blockers.length}`,
    "",
  ];
  return lines.join("\n");
}
function buildReport(validated, fixtureDigest, executions) {
  const failures = executions
    .filter((execution) => !execution.match)
    .map((execution) => ({
      id: execution.id,
      reason: "case observation did not match the fixture oracle",
      expected: execution.oracle,
      observed: execution.observed,
      nextCommand: execution.nextCommand,
      evidenceDigest: execution.evidenceDigest,
    }));
  const blockers = executions
    .filter(
      (execution) =>
        execution.status === "conditional" ||
        execution.status === "unavailable" ||
        !execution.match,
    )
    .map((execution) => execution.blocker);
  const physicalRouteClaims = executions.filter(
    (execution) => execution.matrix === "terminal" && execution.observed.physicalClaim === true,
  ).length;
  const nativeAccessibilityClaims = executions.filter(
    (execution) => execution.matrix === "accessibility" && execution.observed.nativeClaim === true,
  ).length;
  const conditionalCases = executions.filter(
    (execution) => execution.status === "conditional" || execution.status === "unavailable",
  ).length;
  const coverage = Object.fromEntries(
    [...REQUIRED_COVERAGE]
      .toSorted((left, right) => left.localeCompare(right))
      .map((name) => {
        const cases = executions.filter((execution) => execution.coverage === name);
        const enabled =
          cases.length > 0 && cases.every((execution) => execution.status === "passed");
        return [
          name,
          {
            status: enabled ? "enabled" : "disabled",
            caseIds: cases.map((execution) => execution.id),
            reason: enabled
              ? "all required cases passed"
              : "one or more required cases is conditional or unavailable",
          },
        ];
      }),
  );
  const status = failures.length > 0 ? "failed" : conditionalCases > 0 ? "conditional" : "passed";
  return {
    schemaVersion: 1,
    ticket: validated.ticket,
    contractRevision: validated.contractRevision,
    testDate: validated.testDate,
    fixtureDigest,
    executionPolicy: validated.executionPolicy,
    cases: executions,
    coverage,
    claims: {
      physicalRouteClaims,
      nativeAccessibilityClaims,
      conditionalCases,
    },
    failures,
    blockers,
    status,
    failClosed: true,
    nextCommand: blockers[0]?.nextCommand ?? "none",
  };
}
export async function buildReleaseLabArtifacts(lab, options = {}) {
  const validated = validateReleaseLabCases(lab.cases ?? lab);
  const fixtureDigest = lab.fixtureDigest ?? digestJson(lab.cases ?? lab);
  if (!SHA256_PATTERN.test(fixtureDigest)) throw new Error("release lab fixture digest is invalid");
  const requirementsByTarget = new Map(
    validated.cases
      .filter((item) => item.matrix === "terminal")
      .map((item) => [item.id, item.scenarioRequirements]),
  );
  const routeEvidence = validateRouteEvidence(
    options.routeEvidence ?? [],
    options,
    fixtureDigest,
    validated.testDate,
    requirementsByTarget,
  );
  const executions = validated.cases.map((item) =>
    executeReleaseLabCase(item, fixtureDigest, validated.executionPolicy, routeEvidence),
  );
  const report = buildReport(validated, fixtureDigest, executions);
  const evidence = {
    schemaVersion: 1,
    ticket: validated.ticket,
    testDate: validated.testDate,
    fixtureDigest,
    cases: executions.map((execution) => ({
      id: execution.id,
      caseDigest: execution.evidence.caseDigest,
      implementationDigest: execution.evidence.implementationDigest,
      implementationSources: execution.evidence.implementationSources,
      commandDigest: execution.evidence.commandDigest,
      executionDigest: execution.evidence.executionDigest,
      evidenceDigest: execution.evidenceDigest,
    })),
  };
  const failureLog = {
    schemaVersion: 1,
    ticket: validated.ticket,
    testDate: validated.testDate,
    status: report.status,
    failClosed: true,
    failures: report.failures,
    blockers: report.blockers,
    nextCommand: report.nextCommand,
  };
  return {
    "release-lab-report.json": `${JSON.stringify(report, null, 2)}\n`,
    "release-lab-evidence.json": `${JSON.stringify(evidence, null, 2)}\n`,
    "release-lab-failure-log.json": `${JSON.stringify(failureLog, null, 2)}\n`,
    "release-lab-matrix.md": `${releaseMarkdown(report)}\n`,
  };
}
function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryDirectory = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`);
  mkdirSync(temporaryDirectory, { recursive: true });
  try {
    const temporary = join(temporaryDirectory, basename(path));
    writeFileSync(temporary, content);
    renameSync(temporary, path);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}
export function writeReleaseLabArtifacts(outputDirectory, artifacts) {
  mkdirSync(outputDirectory, { recursive: true });
  for (const [name, content] of Object.entries(artifacts)) {
    atomicWrite(join(outputDirectory, name), content);
  }
}
function parseArguments(argv) {
  let output = null;
  let check = false;
  let caseId = null;
  let routeEvidence = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      check = true;
      continue;
    }
    if (argument === "--output" || argument === "--case-id" || argument === "--route-evidence") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${argument} requires a value`);
      if (argument === "--output") output = resolve(value);
      else if (argument === "--case-id") caseId = value;
      else if (argument === "--route-evidence") routeEvidence = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--") continue;
    throw new Error(`unknown option ${argument}`);
  }
  return {
    output,
    check,
    caseId,
    routeEvidence,
  };
}
async function main() {
  const options = parseArguments(process.argv.slice(2));
  const lab = loadReleaseLabCases();
  const validated = validateReleaseLabCases(lab.cases);
  if (options.caseId !== null) {
    const item = validated.cases.find((candidate) => candidate.id === options.caseId);
    if (item === undefined) throw new Error(`unknown release lab case ${options.caseId}`);
    const result = executeReleaseLabCase(item, lab.fixtureDigest, validated.executionPolicy);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.status === "failed") process.exitCode = 1;
    else if (result.status !== "passed") process.exitCode = 2;
    return;
  }
  const routeEvidence =
    options.routeEvidence === null ? [] : readJson(options.routeEvidence, "release route evidence");
  const artifacts = await buildReleaseLabArtifacts(lab, {
    routeEvidence,
  });
  if (options.output !== null && !options.check)
    writeReleaseLabArtifacts(options.output, artifacts);
  const report = JSON.parse(artifacts["release-lab-report.json"]);
  process.stdout.write(
    `${JSON.stringify({
      ticket: validated.ticket,
      output: options.output,
      checkOnly: options.check,
      files: Object.keys(artifacts),
      fixtureDigest: lab.fixtureDigest,
      status: report.status,
      physicalRouteClaims: report.claims.physicalRouteClaims,
    })}\n`,
  );
  if (report.status === "failed") process.exitCode = 1;
  else if (report.status !== "passed") process.exitCode = 2;
}
async function accessibilityProbeMain() {
  const { accessibility, createAccessibilitySnapshot } =
    await import("../../packages/sytui-core/src/index.ts");
  const state = { checked: null, disabled: false, expanded: null, selected: false };
  const snapshot = createAccessibilitySnapshot({
    sessionGeneration: 7n,
    revision: 1n,
    focusedNodeId: 2n,
    nodes: [
      {
        id: 1n,
        parentId: null,
        role: "region",
        name: "workspace",
        state,
        text: "workspace",
      },
      {
        id: 2n,
        parentId: 1n,
        role: "button",
        name: "save",
        value: "ready",
        state: { ...state, selected: true },
        actions: ["focus", "activate"],
      },
    ],
  });
  if (!snapshot.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: snapshot.error.code })}\n`);
    return;
  }
  const view = accessibility.openView(snapshot.value);
  if (!view.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: view.error.code })}\n`);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      focusedNodeId: view.value.focusedNodeId,
      lines: view.value.lines,
      semanticHash: view.value.semanticHash,
    })}\n`,
  );
}
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    if (process.argv.includes(ACCESSIBILITY_PROBE_ARGUMENT)) await accessibilityProbeMain();
    else await main();
  } catch (error) {
    process.stderr.write(
      `release-lab: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
