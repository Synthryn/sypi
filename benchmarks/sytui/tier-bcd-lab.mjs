#!/usr/bin/env node

import { createHash, createPublicKey, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION } from "@sytui/spec";
import { loadReleaseLabCases } from "../../scripts/sytui/release-lab-executor.mjs";
import { executeSecurityCase } from "./tier-c-evaluator.mjs";
import { runFuzzCorpus } from "../../scripts/sytui/security-fuzz-case.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const SCHEDULE_EVALUATOR_SOURCE = join(ROOT, "benchmarks/sytui/tier-bcd-lab.mjs");
const RELEASE_LAB_EXECUTOR_SOURCE = join(ROOT, "scripts/sytui/release-lab-executor.mjs");
const RELEASE_LAB_EXECUTOR_FIXTURE = "packages/sytui-testing/test/fixtures/release-lab-cases.json";
const RELEASE_LAB_EXECUTOR_COMMAND =
  "node scripts/sytui/release-lab-executor.mjs --output $SYTUI_RELEASE_LAB_OUTPUT --route-evidence $SYTUI_RELEASE_ROUTE_EVIDENCE";
const FUZZ_EVALUATOR_SOURCES = Object.freeze([
  "scripts/sytui/security-fuzz-case.mjs",
  "packages/sytui-host-node/src/index.ts",
]);
const ADVERSARIAL_EVALUATOR_SOURCES = Object.freeze([
  "benchmarks/sytui/tier-c-evaluator.mjs",
  "scripts/sytui/security-fuzz-case.mjs",
  "scripts/sytui/security-case-adapter.ts",
  "scripts/sytui/security-release-case.mjs",
  "packages/sytui-extension-host/src/supervisor.ts",
]);
const RELEASE_EXECUTION_SOURCES = Object.freeze([
  "scripts/sytui/release-lab-executor.mjs",
  "scripts/sytui/check-quality.mjs",
  "scripts/sytui/check-security.mjs",
  "packages/sytui-host-node/src/capability.ts",
  "packages/sytui-host-node/src/host-node.ts",
  "packages/sytui-host-node/src/platform-adapter.ts",
  "packages/sytui-host-node/src/session.ts",
  "packages/sytui-core/src/accessibility.ts",
  "packages/sytui-core/src/index.ts",
  "packages/sytui-core/src/accessibility-bridge.ts",
  "packages/sytui-host-node/src/accessibility-host.ts",
  "package.json",
  "package-lock.json",
  "packages/sytui-controllers/package.json",
  "packages/sytui-core/package.json",
  "packages/sytui-extension-host/package.json",
  "packages/sytui-extension-sdk/package.json",
  "packages/sytui-host-node/package.json",
  "packages/sytui-jsx/package.json",
  "packages/sytui-primitives/package.json",
  "packages/sytui-react/package.json",
  "packages/sytui-solid/package.json",
  "packages/sytui-spec/package.json",
  "packages/sytui-testing/package.json",
  "packages/sytui-ui/package.json",
  "packages/sytui-vue/package.json",
  "node_modules/tsx/package.json",
  "node_modules/tsx/dist/cli.mjs",
]);
const RELEASE_EXECUTION_ENVIRONMENT_KEYS = Object.freeze([
  "SYPI_CODING_AGENT_DIR",
  "SYTUI_ROUTE_ATTESTATION_TRUST_PATH",
  "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256",
  "SYTUI_ROUTE_ADMISSION_PATH",
  "SYTUI_ROUTE_ADMISSION_MARKER_PATH",
  "SYTUI_ROUTE_ADMISSION_CONSUMER_COMMAND",
  "SYTUI_ROUTE_ADMISSION_CONSUME_RESPONSE_PATH",
]);
export const TIER_BCD_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/tier-bcd-jobs.json",
);
export const PARSER_WITNESSES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/parser-witnesses.json",
);
export const ADVERSARIAL_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/adversarial-security-cases.json",
);
export const FUZZ_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/tier-c-fuzz-cases.json",
);
const PACKAGE_LOCK_PATH = join(ROOT, "package-lock.json");
const PACKAGE_PATH = join(ROOT, "node_modules/@xterm/headless/package.json");
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const CRON_PATTERN = /^\S+ \S+ \S+ \S+ \S+$/u;
const RECEIPT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/u;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const TEST_EXECUTION_CACHE_TOKEN = Symbol("sytui-test-execution-cache");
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
const JOB_KINDS = new Set(["pty", "conpty", "multiplexer"]);
const SCHEDULE_KINDS = new Set(["fuzz", "adversarial", "release-lab"]);
const EVIDENCE_FIELDS = [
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
const ATTESTATION_FIELDS = [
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
  "signature",
];
const PROBE_FIELDS = ["routeObserved", "ptyObserved", "conptyObserved", "multiplexerObserved"];
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{64,}$/u;
const TRUSTED_ISSUER = "sytui-controlled-ci";
const CORE_SPEC_REVISION = `${SYTUI_CORE_CONTRACT_ID}:${SYTUI_CORE_REVISION}`;
const SCHEDULE_TRUSTED_ISSUER = "sytui-controlled-scheduler";
const SCHEDULE_ENVELOPE_FIELDS = [
  "schemaVersion",
  "algorithm",
  "issuer",
  "keyId",
  "scheduleId",
  "runId",
  "uniqueRunId",
  "workflowId",
  "startedAt",
  "finishedAt",
  "commit",
  "specRevision",
  "fixtureDigest",
  "evaluatorDigest",
  "runDigest",
  "status",
  "exitCode",
  "signature",
];
const SCHEDULE_RUN_DIGEST_EXCLUDED_FIELDS = new Set(["scheduler", "signature"]);
const SCHEDULE_RECEIPT_FIELDS = [
  "schemaVersion",
  "ticket",
  "testDate",
  "status",
  "failClosed",
  "runDigest",
  "failures",
  "blockers",
  "capabilityDisables",
  "scheduler",
  "runs",
  "nextCommand",
];
const SCHEDULE_UNSIGNED_RECEIPT_FIELDS = [
  "schemaVersion",
  "ticket",
  "testDate",
  "scheduleId",
  "status",
  "failClosed",
  "runDigest",
  "run",
];
const SCHEDULER_ENVELOPE_ENV = "SYTUI_SCHEDULER_ENVELOPE_PATH";
const SCHEDULER_TRUST_ENV = "SYTUI_SCHEDULER_TRUST_PATH";
const SCHEDULER_TRUST_DIGEST_ENV = "SYTUI_SCHEDULER_TRUST_SHA256";
const ROUTE_ATTESTATION_TRUST_ENV = "SYTUI_ROUTE_ATTESTATION_TRUST_PATH";
const ROUTE_ATTESTATION_TRUST_DIGEST_ENV = "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256";
const CONTROL_PLANE_ROOT_KEY_ID = "sytui-control-plane-root-01";
const CONTROL_PLANE_ROOT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA2Vhs3a4+Ms7HupYTszIDRnqQQAl5uKj/aEUXsL1qaAo=
-----END PUBLIC KEY-----`;
const CONTROL_PLANE_ROOT_DIGEST =
  "7fcf98f4610c4dac6c313b79482eb8143354517228d74150bcd1bc4a499ba961";
const CONTROLLED_SCHEDULER_INPUT = Symbol("controlled scheduler input");
const CONTROLLED_ROUTE_ATTESTATION = Symbol("controlled route attestation");
const UNSIGNED_SCHEDULE_RUN = Symbol("unsigned schedule run");

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireArray(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must be a non-empty array`);
  }
  return value;
}

function requireBoolean(value, label) {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireDate(value, label) {
  const date = requireString(value, label);
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`${label} must be an ISO calendar date`);
  }
  return date;
}

function requireSha256(value, label) {
  const digest = requireString(value, label);
  if (!SHA256_PATTERN.test(digest)) throw new Error(`${label} must be a SHA-256 digest`);
  return digest;
}

function requireExactKeys(value, keys, label) {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) throw new Error(`${label} has an unknown field ${key}`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`${label}.${key} is required`);
  }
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

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digestJson(value) {
  return sha256Text(canonicalize(value));
}

export function createTestExecutionCache() {
  return Object.freeze({
    testOnly: true,
    token: TEST_EXECUTION_CACHE_TOKEN,
    values: new Map(),
  });
}

export function isTestExecutionCache(value) {
  return (
    isRecord(value) &&
    value.testOnly === true &&
    value.token === TEST_EXECUTION_CACHE_TOKEN &&
    value.values instanceof Map
  );
}

function cachedExecution(cache, key, execute) {
  if (!isTestExecutionCache(cache)) return execute();
  const cached = cache.values.get(key);
  if (cached !== undefined) return structuredClone(cached);
  const value = execute();
  cache.values.set(key, structuredClone(value));
  return value;
}

function evaluatorCacheKey(paths) {
  return paths
    .map((relativePath) => {
      const path = join(ROOT, relativePath);
      return [relativePath, existsSync(path) ? sha256Text(readFileSync(path)) : null];
    })
    .toSorted(([left], [right]) => left.localeCompare(right));
}

function releaseExecutionCacheKey(fixtureDigest, routeEvidence) {
  const environment = Object.fromEntries(
    RELEASE_EXECUTION_ENVIRONMENT_KEYS.map((name) => {
      const value = process.env[name] ?? null;
      const fileDigest =
        value !== null && name.endsWith("_PATH") && existsSync(value)
          ? sha256Text(readFileSync(value))
          : null;
      return [name, { value, fileDigest }];
    }),
  );
  if (
    [
      "SYTUI_ROUTE_ADMISSION_PATH",
      "SYTUI_ROUTE_ADMISSION_MARKER_PATH",
      "SYTUI_ROUTE_ADMISSION_CONSUMER_COMMAND",
      "SYTUI_ROUTE_ADMISSION_CONSUME_RESPONSE_PATH",
    ].some((name) => environment[name].value !== null)
  ) {
    return null;
  }
  return digestJson({
    kind: "release-lab",
    fixtureDigest,
    routeEvidence,
    environment,
    evaluatorSources: evaluatorCacheKey(RELEASE_EXECUTION_SOURCES),
  });
}

function scheduleRunPayload(run) {
  const value = requireRecord(run, "scheduled run");
  return Object.fromEntries(
    Object.keys(value)
      .filter((field) => !SCHEDULE_RUN_DIGEST_EXCLUDED_FIELDS.has(field))
      .map((field) => [field, value[field]]),
  );
}

/** Digest the exact evaluator result that a scheduler envelope admits. */
export function scheduleRunDigest(run) {
  return digestJson(scheduleRunPayload(run));
}

function scheduleImplementationDigests(run) {
  const runner = requireRecord(run.runner, "scheduled run.runner");
  const values = requireArray(runner.implementationDigests, "scheduled run evaluator digests");
  const unique = new Set();
  values.forEach((value, index) => {
    const digest = requireSha256(value, `scheduled run evaluator digest ${index}`);
    unique.add(digest);
  });
  if (unique.size === 0) throw new Error("scheduled run has no evaluator implementation digest");
  return [...unique].toSorted((left, right) => left.localeCompare(right));
}

/** Digest all implementation identities used by a scheduled evaluator run. */
export function scheduleEvaluatorDigest(run) {
  return digestJson(scheduleImplementationDigests(run));
}

function immutableSchedulerFile(path, label) {
  const resolved = resolve(path);
  const stat = statSync(resolved);
  if (!stat.isFile()) throw new Error(`${label} is not a regular file`);
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new Error(`${label} is writable by another account`);
  }
  const bytes = readFileSync(resolved);
  return { resolved, bytes, value: JSON.parse(bytes.toString("utf8")) };
}

function schedulerTrustEntries(value) {
  const record = requireRecord(value, "scheduler trust anchor");
  if (Object.hasOwn(record, "keys")) {
    if (record.schemaVersion !== 1 || record.issuer !== SCHEDULE_TRUSTED_ISSUER) {
      throw new Error("scheduler trust anchor schema or issuer is invalid");
    }
    return requireRecord(record.keys, "scheduler trust anchor.keys");
  }
  return record;
}

function routeAttestationTrustEntries(value) {
  const record = requireRecord(value, "route attestation trust anchor");
  requireExactKeys(record, ["schemaVersion", "issuer", "keys"], "route attestation trust anchor");
  if (record.schemaVersion !== 1 || record.issuer !== TRUSTED_ISSUER) {
    throw new Error("route attestation trust anchor schema or issuer is invalid");
  }
  const keys = requireRecord(record.keys, "route attestation trust anchor.keys");
  if (Object.keys(keys).length === 0) {
    throw new Error("route attestation trust anchor has no keys");
  }
  for (const [keyId, valueForKey] of Object.entries(keys)) {
    requireString(keyId, "route attestation trust key id");
    const key = requireRecord(valueForKey, `route attestation trust key ${keyId}`);
    requireExactKeys(key, ["workerId", "publicKey"], `route attestation trust key ${keyId}`);
    requireString(key.workerId, `route attestation trust key ${keyId}.workerId`);
    const publicKey = requireString(
      key.publicKey,
      `route attestation trust key ${keyId}.publicKey`,
    );
    try {
      const keyObject = createPublicKey(publicKey);
      if (keyObject.asymmetricKeyType !== "ed25519") {
        throw new Error("public key is not Ed25519");
      }
    } catch (error) {
      throw new Error(
        `route attestation trust key ${keyId}.publicKey is invalid: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  return keys;
}

function controlPlaneRegistryPayload(value) {
  return Object.fromEntries(
    Object.keys(value)
      .filter((field) => field !== "signature")
      .map((field) => [field, value[field]]),
  );
}

function verifyControlPlaneRegistry(value, issuer, label) {
  const registry = requireRecord(value, label);
  requireExactKeys(registry, ["schemaVersion", "issuer", "keyId", "keys", "signature"], label);
  if (registry.schemaVersion !== 1 || registry.issuer !== issuer) {
    throw new Error(`${label} schema or issuer is invalid`);
  }
  if (registry.keyId !== CONTROL_PLANE_ROOT_KEY_ID) {
    throw new Error(`${label} root key id is not approved`);
  }
  const signature = requireString(registry.signature, `${label}.signature`);
  if (!SIGNATURE_PATTERN.test(signature)) throw new Error(`${label}.signature is malformed`);
  let verified = false;
  try {
    verified = verify(
      null,
      Buffer.from(canonicalize(controlPlaneRegistryPayload(registry))),
      createPublicKey(CONTROL_PLANE_ROOT_PUBLIC_KEY),
      Buffer.from(signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `${label} root signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!verified) throw new Error(`${label} root signature is invalid`);
  return {
    keys: requireRecord(registry.keys, `${label}.keys`),
    rootKeyId: CONTROL_PLANE_ROOT_KEY_ID,
    rootDigest: CONTROL_PLANE_ROOT_DIGEST,
    anchorDigest: sha256Text(canonicalize(controlPlaneRegistryPayload(registry))),
  };
}

function controlledRouteTrust(options) {
  const marker = options[CONTROLLED_ROUTE_ATTESTATION];
  if (!isRecord(marker) || marker.validated !== true || !isRecord(marker.keys)) return null;
  return trustedKeyMap(marker.keys);
}

/**
 * Load the pinned route-attestation trust registry used by a controlled worker.
 * A caller-provided path is only a lookup hint; the independently provisioned
 * SHA-256 environment pin and the private marker are required before any key
 * can admit a physical route claim.
 */
export function loadControlledRouteAttestationInput(paths = {}) {
  const trustPath =
    paths.trustPath ??
    process.env[ROUTE_ATTESTATION_TRUST_ENV] ??
    process.env.SYTUI_ROUTE_ATTESTATION_TRUST;
  if (trustPath === undefined) return {};
  if (typeof trustPath !== "string" || trustPath.length === 0) {
    return { routeAttestationInputError: "controlled route attestation trust path is missing" };
  }
  try {
    const expectedTrustDigest = process.env[ROUTE_ATTESTATION_TRUST_DIGEST_ENV];
    if (typeof expectedTrustDigest !== "string" || !SHA256_PATTERN.test(expectedTrustDigest)) {
      throw new Error("controlled route attestation trust anchor digest is not provisioned");
    }
    const trustFile = immutableSchedulerFile(trustPath, "route attestation trust anchor");
    const actualTrustDigest = sha256Text(trustFile.bytes);
    if (actualTrustDigest !== expectedTrustDigest) {
      throw new Error("controlled route attestation trust anchor digest does not match its pin");
    }
    const registry = verifyControlPlaneRegistry(
      trustFile.value,
      TRUSTED_ISSUER,
      "route attestation trust registry",
    );
    const entries = routeAttestationTrustEntries({
      schemaVersion: 1,
      issuer: TRUSTED_ISSUER,
      keys: registry.keys,
    });
    const immutableEntries = Object.fromEntries(
      Object.entries(entries).map(([keyId, valueForKey]) => [
        keyId,
        Object.freeze({ ...valueForKey }),
      ]),
    );
    Object.freeze(immutableEntries);
    const marker = Object.freeze({
      validated: true,
      keys: immutableEntries,
      trustDigest: actualTrustDigest,
      anchorDigest: registry.anchorDigest,
      rootKeyId: registry.rootKeyId,
      rootDigest: registry.rootDigest,
      trustPath: trustFile.resolved,
    });
    return {
      attestationTrust: new Map(Object.entries(immutableEntries)),
      attestationTrustMode: "controlled",
      attestationTrustDigest: actualTrustDigest,
      attestationTrustAnchorDigest: registry.anchorDigest,
      attestationTrustRootKeyId: registry.rootKeyId,
      attestationTrustRootDigest: registry.rootDigest,
      attestationTrustPath: trustFile.resolved,
      [CONTROLLED_ROUTE_ATTESTATION]: marker,
    };
  } catch (error) {
    return {
      routeAttestationInputError: `controlled route attestation trust is unavailable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

export function loadControlledRouteAttestationTrust(paths = {}) {
  return loadControlledRouteAttestationInput(paths);
}

/**
 * Load a scheduler envelope and a separately pinned trust anchor for a
 * credentialless controlled run. The trust file's exact bytes are pinned by
 * an independently provisioned digest; caller options alone are never enough.
 */
export function loadControlledSchedulerInput(paths = {}) {
  const envelopePath =
    paths.envelopePath ??
    process.env[SCHEDULER_ENVELOPE_ENV] ??
    process.env.SYTUI_SCHEDULER_ENVELOPE;
  const trustPath =
    paths.trustPath ?? process.env[SCHEDULER_TRUST_ENV] ?? process.env.SYTUI_SCHEDULER_TRUST;
  if (envelopePath === undefined && trustPath === undefined) return {};
  if (typeof envelopePath !== "string" || envelopePath.length === 0) {
    return { schedulerInputError: "controlled scheduler envelope path is missing" };
  }
  if (typeof trustPath !== "string" || trustPath.length === 0) {
    return { schedulerInputError: "controlled scheduler trust anchor path is missing" };
  }
  try {
    const expectedTrustDigest = process.env[SCHEDULER_TRUST_DIGEST_ENV];
    if (typeof expectedTrustDigest !== "string" || !SHA256_PATTERN.test(expectedTrustDigest)) {
      throw new Error("controlled scheduler trust anchor digest is not provisioned");
    }
    const envelopeFile = immutableSchedulerFile(envelopePath, "scheduler envelope");
    const trustFile = immutableSchedulerFile(trustPath, "scheduler trust anchor");
    const actualTrustDigest = sha256Text(trustFile.bytes);
    if (actualTrustDigest !== expectedTrustDigest) {
      throw new Error("controlled scheduler trust anchor digest does not match its pin");
    }
    const workflowId = process.env.SYTUI_SCHEDULER_WORKFLOW_ID;
    const uniqueRunId = process.env.SYTUI_SCHEDULER_UNIQUE_RUN_ID;
    const registry = verifyControlPlaneRegistry(
      trustFile.value,
      SCHEDULE_TRUSTED_ISSUER,
      "scheduler trust registry",
    );
    return {
      schedulerEnvelope: requireRecord(envelopeFile.value, "scheduler envelope"),
      schedulerTrust: new Map(
        Object.entries(
          schedulerTrustEntries({
            schemaVersion: 1,
            issuer: SCHEDULE_TRUSTED_ISSUER,
            keys: registry.keys,
          }),
        ),
      ),
      schedulerTrustMode: "controlled",
      schedulerTrustDigest: actualTrustDigest,
      schedulerTrustAnchorDigest: registry.anchorDigest,
      schedulerTrustRootKeyId: registry.rootKeyId,
      schedulerTrustRootDigest: registry.rootDigest,
      schedulerTrustPath: trustFile.resolved,
      schedulerEnvelopePath: envelopeFile.resolved,
      [CONTROLLED_SCHEDULER_INPUT]: true,
      ...(workflowId === undefined
        ? {}
        : { expectedWorkflowId: requireString(workflowId, "scheduler workflow id") }),
      ...(uniqueRunId === undefined
        ? {}
        : { expectedUniqueRunId: requireString(uniqueRunId, "scheduler unique run id") }),
    };
  } catch (error) {
    return {
      schedulerInputError: `controlled scheduler input is unavailable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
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

function validateJob(job, index) {
  const value = requireRecord(job, `job ${index}`);
  const id = requireString(value.id, `job ${index}.id`);
  const tier = requireString(value.tier, `job ${id}.tier`);
  if (tier !== "B") throw new Error(`job ${id} must be a Tier B job`);
  const kind = requireString(value.kind, `job ${id}.kind`);
  if (!JOB_KINDS.has(kind)) throw new Error(`job ${id} has an invalid kind ${kind}`);
  const platforms = requireArray(value.platforms, `job ${id}.platforms`);
  platforms.forEach((platform, platformIndex) =>
    requireString(platform, `job ${id}.platforms[${platformIndex}]`),
  );
  const trigger = requireRecord(value.trigger, `job ${id}.trigger`);
  if (trigger.kind !== "change") throw new Error(`job ${id} must be change-triggered`);
  requireArray(trigger.events, `job ${id}.trigger.events`).forEach((event, eventIndex) =>
    requireString(event, `job ${id}.trigger.events[${eventIndex}]`),
  );
  requireArray(trigger.paths, `job ${id}.trigger.paths`).forEach((path, pathIndex) =>
    requireString(path, `job ${id}.trigger.paths[${pathIndex}]`),
  );
  requireString(value.command, `job ${id}.command`);
  requireArray(value.requiredEvidence, `job ${id}.requiredEvidence`).forEach((field, fieldIndex) =>
    requireString(field, `job ${id}.requiredEvidence[${fieldIndex}]`),
  );
  requireString(value.nextCommand, `job ${id}.nextCommand`);
  if (kind === "multiplexer") requireString(value.multiplexer, `job ${id}.multiplexer`);
  if (kind === "conpty" && !platforms.includes("win32")) {
    throw new Error(`job ${id} ConPTY must include win32`);
  }
  return value;
}

function validateSchedule(schedule, index, cases) {
  const value = requireRecord(schedule, `schedule ${index}`);
  const id = requireString(value.id, `schedule ${index}.id`);
  const tier = requireString(value.tier, `schedule ${id}.tier`);
  if (tier !== "C" && tier !== "D") throw new Error(`schedule ${id} has invalid tier ${tier}`);
  const kind = requireString(value.kind, `schedule ${id}.kind`);
  if (!SCHEDULE_KINDS.has(kind)) throw new Error(`schedule ${id} has invalid kind ${kind}`);
  const cron = requireString(value.cron, `schedule ${id}.cron`);
  if (!CRON_PATTERN.test(cron)) throw new Error(`schedule ${id}.cron is not a five-field cron`);
  if (value.timezone !== "UTC") throw new Error(`schedule ${id} must use UTC`);
  requireString(value.command, `schedule ${id}.command`);
  requireString(value.fixture, `schedule ${id}.fixture`);
  requireString(value.nextCommand, `schedule ${id}.nextCommand`);
  if (kind === "release-lab" && tier !== "D") {
    throw new Error(`schedule ${id} release-lab must be Tier D`);
  }
  if (kind !== "release-lab" && tier !== "C") {
    throw new Error(`schedule ${id} corpus job must be Tier C`);
  }
  const expectedFixture =
    kind === "release-lab"
      ? "packages/sytui-testing/test/fixtures/parser-witnesses.json"
      : kind === "fuzz"
        ? "packages/sytui-testing/test/fixtures/tier-c-fuzz-cases.json"
        : "packages/sytui-testing/test/fixtures/adversarial-security-cases.json";
  if (value.fixture !== expectedFixture) {
    throw new Error(`schedule ${id} references the wrong fixture for ${kind}`);
  }
  if (!existsSync(join(ROOT, value.fixture))) {
    throw new Error(`schedule ${id} references a missing fixture`);
  }
  if (!isRecord(cases)) throw new Error("tier B-D cases must be an object");
  return value;
}

function routeForJob(job) {
  if (job.kind === "pty") return "posix-pty";
  if (job.kind === "conpty") return "conpty";
  if (job.kind === "multiplexer") return job.multiplexer;
  throw new Error(`job ${job.id} has no route mapping`);
}

function validateReleaseTarget(target, index, jobsById, witnessIds) {
  const value = requireRecord(target, `release target ${index}`);
  const id = requireString(value.id, `release target ${index}.id`);
  const platform = requireString(value.platform, `release target ${id}.platform`);
  if (!PLATFORM_PATTERN.test(platform)) {
    throw new Error(`release target ${id}.platform is not a supported platform`);
  }
  const architecture = requireString(value.architecture, `release target ${id}.architecture`);
  if (!ARCHITECTURES.has(architecture)) {
    throw new Error(`release target ${id}.architecture is not a supported architecture`);
  }
  const route = requireString(value.route, `release target ${id}.route`);
  const job = requireString(value.job, `release target ${id}.job`);
  const jobDefinition = jobsById.get(job);
  if (jobDefinition === undefined)
    throw new Error(`release target ${id} references unknown job ${job}`);
  if (!jobDefinition.platforms.includes(platform)) {
    throw new Error(`release target ${id} platform does not belong to job ${job}`);
  }
  if (route !== routeForJob(jobDefinition)) {
    throw new Error(`release target ${id} route does not match job ${job}`);
  }
  const witness = requireString(value.witness, `release target ${id}.witness`);
  if (!witnessIds.has(witness)) {
    throw new Error(`release target ${id} references unknown witness ${witness}`);
  }
  return value;
}

function validateWitness(witness, index) {
  const value = requireRecord(witness, `parser witness ${index}`);
  const id = requireString(value.id, `parser witness ${index}.id`);
  requireString(value.family, `parser witness ${id}.family`);
  requireString(value.source, `parser witness ${id}.source`);
  requireBoolean(value.testOnly, `parser witness ${id}.testOnly`);
  if (value.testOnly !== true) throw new Error(`parser witness ${id} must be test-only`);
  if (value.label !== "test-only parser witness") {
    throw new Error(`parser witness ${id} has an invalid test-only label`);
  }
  if (id === "xterm-js-headless") {
    requireString(value.package, `parser witness ${id}.package`);
    requireString(value.expectedVersion, `parser witness ${id}.expectedVersion`);
    requireString(value.expectedLicense, `parser witness ${id}.expectedLicense`);
    requireString(value.expectedIntegrity, `parser witness ${id}.expectedIntegrity`);
    requireString(value.expectedSha256, `parser witness ${id}.expectedSha256`);
  } else {
    if (value.availability !== "conditional") {
      throw new Error(`parser witness ${id} without a package must be conditional`);
    }
    requireString(value.reason, `parser witness ${id}.reason`);
    for (const field of [
      "package",
      "expectedVersion",
      "expectedLicense",
      "expectedIntegrity",
      "expectedSha256",
    ]) {
      if (value[field] !== null)
        throw new Error(`conditional parser witness ${id} cannot pin ${field}`);
    }
  }
  return value;
}

function validateAdversarialCorpus(corpus) {
  const value = requireRecord(corpus, "adversarial corpus");
  if (value.schemaVersion !== 1) throw new Error("adversarial corpus schemaVersion must be 1");
  requireString(value.contractRevision, "adversarial corpus contractRevision");
  const entries = requireArray(value.corpus, "adversarial corpus corpus");
  requireUniqueIds(entries, "adversarial corpus corpus");
  entries.forEach((entry, index) => {
    const item = requireRecord(entry, `adversarial corpus entry ${index}`);
    requireString(item.class, `adversarial corpus entry ${index}.class`);
    requireString(item.boundary, `adversarial corpus entry ${index}.boundary`);
    requireRecord(item.expected, `adversarial corpus entry ${index}.expected`);
  });
  return value;
}

export function loadTierBcdLab(options = {}) {
  const casesPath = options.casesPath ?? TIER_BCD_CASES_PATH;
  const witnessesPath = options.witnessesPath ?? PARSER_WITNESSES_PATH;
  const adversarialPath = options.adversarialPath ?? ADVERSARIAL_CASES_PATH;
  const fuzzPath = options.fuzzPath ?? FUZZ_CASES_PATH;
  const cases = readJson(casesPath, "Tier B-D cases");
  const witnesses = readJson(witnessesPath, "parser witnesses");
  const adversarial = readJson(adversarialPath, "adversarial corpus");
  const fuzz = readJson(fuzzPath, "parser fuzz corpus");
  return {
    cases,
    witnesses,
    adversarial,
    fuzz,
    casesPath,
    witnessesPath,
    adversarialPath,
    fuzzPath,
    fixtureDigest: digestJson({ cases, witnesses, adversarial }),
  };
}

export function validateTierBcdLab(lab) {
  const cases = requireRecord(lab.cases, "Tier B-D cases");
  if (cases.schemaVersion !== 1) throw new Error("Tier B-D cases schemaVersion must be 1");
  requireString(cases.contractRevision, "Tier B-D cases contractRevision");
  const triggerPolicy = requireRecord(cases.triggerPolicy, "Tier B-D cases triggerPolicy");
  requireString(triggerPolicy.routeEvidence, "Tier B-D cases triggerPolicy.routeEvidence");
  requireString(triggerPolicy.routeAttestation, "Tier B-D cases triggerPolicy.routeAttestation");
  const testDate = requireDate(cases.testDate, "Tier B-D cases testDate");
  const jobs = requireArray(cases.jobs, "Tier B-D cases jobs");
  requireUniqueIds(jobs, "Tier B-D cases jobs");
  jobs.forEach(validateJob);
  const schedules = requireArray(cases.schedules, "Tier B-D cases schedules");
  requireUniqueIds(schedules, "Tier B-D cases schedules");
  schedules.forEach((schedule, index) => validateSchedule(schedule, index, cases));
  const witnesses = requireRecord(lab.witnesses, "parser witnesses");
  if (witnesses.schemaVersion !== 1) throw new Error("parser witnesses schemaVersion must be 1");
  requireString(witnesses.lockRevision, "parser witnesses lockRevision");
  const witnessDate = requireDate(witnesses.testDate, "parser witnesses testDate");
  if (witnessDate !== testDate) throw new Error("Tier B-D and parser witness dates differ");
  const witnessEntries = requireArray(witnesses.witnesses, "parser witnesses witnesses");
  const witnessIds = requireUniqueIds(witnessEntries, "parser witnesses witnesses");
  witnessEntries.forEach(validateWitness);
  if (
    !witnessIds.has("xterm-js-headless") ||
    !witnessIds.has("vt100") ||
    !witnessIds.has("wezterm")
  ) {
    throw new Error("parser witnesses must include xterm.js headless, vt100, and WezTerm");
  }
  const adversarial = validateAdversarialCorpus(lab.adversarial);
  const fuzz = requireRecord(lab.fuzz, "parser fuzz corpus");
  if (fuzz.schemaVersion !== 1) throw new Error("parser fuzz corpus schemaVersion must be 1");
  requireString(fuzz.contractRevision, "parser fuzz corpus contractRevision");
  const targets = requireArray(cases.releaseTargets, "Tier B-D cases releaseTargets");
  requireUniqueIds(targets, "Tier B-D cases releaseTargets");
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  targets.forEach((target, index) => validateReleaseTarget(target, index, jobsById, witnessIds));
  if (lab.fixtureDigest !== undefined && !SHA256_PATTERN.test(lab.fixtureDigest)) {
    throw new Error("Tier B-D fixtureDigest must be a SHA-256 digest");
  }
  return {
    cases,
    witnesses,
    adversarial,
    fuzz,
    fixtureDigest: lab.fixtureDigest ?? null,
    testDate,
    jobs,
    schedules,
    witnessEntries,
    targets,
  };
}

function packageLockEntry() {
  if (!existsSync(PACKAGE_LOCK_PATH)) return null;
  const lock = readJson(PACKAGE_LOCK_PATH, "package lock");
  const packages = requireRecord(lock.packages, "package lock packages");
  const entry = packages["node_modules/@xterm/headless"];
  return isRecord(entry) ? entry : null;
}

function unavailableWitness(witness, reason) {
  return {
    id: witness.id,
    family: witness.family,
    label: witness.label,
    testOnly: true,
    availability: "conditional",
    package: null,
    version: null,
    license: null,
    integrity: null,
    hash: null,
    sha256: null,
    reason,
  };
}

function lockWitness(witness) {
  if (witness.package === null) {
    return unavailableWitness(witness, witness.reason);
  }
  const lockEntry = packageLockEntry();
  if (lockEntry === null || !existsSync(PACKAGE_PATH)) {
    return unavailableWitness(witness, "the pinned package or package-lock entry is unavailable");
  }
  const packageJson = readJson(PACKAGE_PATH, "xterm.js headless package");
  const lockHash = digestJson(lockEntry);
  if (
    packageJson.version !== witness.expectedVersion ||
    packageJson.license !== witness.expectedLicense ||
    lockEntry.version !== witness.expectedVersion ||
    lockEntry.license !== witness.expectedLicense ||
    lockEntry.integrity !== witness.expectedIntegrity ||
    lockHash !== witness.expectedSha256
  ) {
    throw new Error("xterm.js headless does not match the pinned package-lock witness");
  }
  return {
    id: witness.id,
    family: witness.family,
    label: witness.label,
    testOnly: true,
    availability: "available",
    package: witness.package,
    version: packageJson.version,
    license: packageJson.license,
    integrity: lockEntry.integrity,
    hash: lockHash,
    sha256: lockHash,
    sourceHash: sha256Text(readFileSync(PACKAGE_PATH, "utf8")),
  };
}

async function probeXterm(witness) {
  if (witness.availability !== "available") {
    return { status: "conditional", reason: witness.reason };
  }
  try {
    const module = await import("@xterm/headless");
    const api = module.Terminal === undefined ? module.default : module;
    const terminal = new api.Terminal({ allowProposedApi: true, cols: 20, rows: 3 });
    const text = await new Promise((_resolve) => {
      terminal.write("\u001b[31mred\u001b[0m\r\nok", () => {
        const first = terminal.buffer.active.getLine(0)?.translateToString(true) ?? "";
        const second = terminal.buffer.active.getLine(1)?.translateToString(true) ?? "";
        _resolve(`${first}\n${second}`);
      });
    });
    terminal.dispose();
    return { status: "passed", outputHash: sha256Text(text) };
  } catch (error) {
    return {
      status: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function hostObservation() {
  return {
    platform: process.platform,
    architecture: process.arch,
    runtime: `Node ${process.versions.node}`,
    routeObserved: false,
    ptyObserved: false,
    source: "process diagnostics only; no terminal route was opened",
  };
}

function evidencePayload(evidence) {
  return Object.fromEntries(EVIDENCE_FIELDS.map((field) => [field, evidence[field]]));
}

export function routeEvidenceDigest(evidence) {
  return sha256Text(canonicalize(evidencePayload(evidence)));
}

function attestationPayload(attestation) {
  return Object.fromEntries(
    ATTESTATION_FIELDS.filter((field) => field !== "signature").map((field) => [
      field,
      attestation[field],
    ]),
  );
}

export function routeAttestationPayload(attestation) {
  return canonicalize(attestationPayload(attestation));
}

function trustedKeyMap(value) {
  if (value instanceof Map) return value;
  if (!isRecord(value)) return new Map();
  return new Map(Object.entries(value));
}

function expectedCommit(options) {
  const commit = options.expectedCommit ?? process.env.SYTUI_COMMIT_SHA;
  if (typeof commit === "string" && COMMIT_PATTERN.test(commit)) return commit;
  const githubSha = process.env.GITHUB_SHA;
  return typeof githubSha === "string" && COMMIT_PATTERN.test(githubSha) ? githubSha : null;
}

function trustedAttestation(evidence, target, job, options, fixtureDigest, testDate) {
  const attestation = requireRecord(
    evidence.attestation,
    `route evidence ${target.id}.attestation`,
  );
  requireExactKeys(attestation, ATTESTATION_FIELDS, `route evidence ${target.id}.attestation`);
  if (attestation.schemaVersion !== 1 || attestation.algorithm !== "ed25519") {
    throw new Error(`route evidence ${target.id} attestation algorithm is unsupported`);
  }
  if (attestation.issuer !== TRUSTED_ISSUER) {
    throw new Error(`route evidence ${target.id} attestation issuer is untrusted`);
  }
  for (const [field, expected] of [
    ["workerId", evidence.workerId],
    ["targetId", target.id],
    ["jobId", job.id],
    ["platform", target.platform],
    ["architecture", target.architecture],
    ["route", target.route],
    ["receiptId", evidence.receiptId],
    ["observedAt", evidence.observedAt],
    ["source", evidence.source],
  ]) {
    if (attestation[field] !== expected) {
      throw new Error(`route evidence ${target.id} attestation ${field} does not match envelope`);
    }
  }
  requireString(attestation.keyId, `route evidence ${target.id} attestation.keyId`);
  requireString(attestation.commit, `route evidence ${target.id} attestation.commit`);
  if (!COMMIT_PATTERN.test(attestation.commit)) {
    throw new Error(`route evidence ${target.id} attestation commit is not a full Git commit`);
  }
  const commit = expectedCommit(options);
  if (commit === null || attestation.commit !== commit) {
    throw new Error(`route evidence ${target.id} attestation commit is stale or unverifiable`);
  }
  const controlledTrust = controlledRouteTrust(options);
  if (controlledTrust === null) {
    throw new Error(
      `route evidence ${target.id} ${options.routeAttestationInputError ?? "caller-provided trust is test-only"}`,
    );
  }
  if (attestation.specRevision !== options.expectedSpecRevision) {
    throw new Error(`route evidence ${target.id} attestation spec revision is stale`);
  }
  if (attestation.fixtureDigest !== fixtureDigest) {
    throw new Error(`route evidence ${target.id} attestation fixture digest is stale`);
  }
  requireDate(attestation.observedAt, `route evidence ${target.id} attestation observedAt`);
  if (attestation.observedAt !== testDate) {
    throw new Error(`route evidence ${target.id} attestation observation is stale`);
  }
  const probe = requireRecord(attestation.probe, `route evidence ${target.id} attestation.probe`);
  requireExactKeys(probe, PROBE_FIELDS, `route evidence ${target.id} attestation.probe`);
  for (const field of PROBE_FIELDS)
    requireBoolean(probe[field], `route evidence ${target.id}.${field}`);
  if (!probe.routeObserved || !probe.ptyObserved) {
    throw new Error(`route evidence ${target.id} attestation did not observe a PTY route`);
  }
  if (probe.conptyObserved !== (job.kind === "conpty")) {
    throw new Error(`route evidence ${target.id} attestation ConPTY observation mismatches job`);
  }
  if (probe.multiplexerObserved !== (job.kind === "multiplexer")) {
    throw new Error(
      `route evidence ${target.id} attestation multiplexer observation mismatches job`,
    );
  }
  if (typeof attestation.signature !== "string" || !SIGNATURE_PATTERN.test(attestation.signature)) {
    throw new Error(`route evidence ${target.id} attestation signature is malformed`);
  }
  const trusted = controlledTrust.get(attestation.keyId);
  if (!isRecord(trusted) || trusted.workerId !== evidence.workerId) {
    throw new Error(`route evidence ${target.id} attestation key is not trusted for this worker`);
  }
  requireString(trusted.publicKey, `trusted attestation key ${attestation.keyId}.publicKey`);
  let verified = false;
  try {
    verified = verify(
      null,
      Buffer.from(routeAttestationPayload(attestation)),
      createPublicKey(trusted.publicKey),
      Buffer.from(attestation.signature, "base64url"),
    );
  } catch (error) {
    throw new Error(
      `route evidence ${target.id} attestation signature could not be verified: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!verified) throw new Error(`route evidence ${target.id} attestation signature is invalid`);
  return {
    ...evidence,
    attestation,
    evidenceSource: evidence.source,
    attestationStatus: "verified",
    attestationTrustDigest: options.attestationTrustDigest ?? null,
    attestationTrustAnchorDigest: options.attestationTrustAnchorDigest ?? null,
    attestationTrustRootKeyId: options.attestationTrustRootKeyId ?? null,
    attestationTrustRootDigest: options.attestationTrustRootDigest ?? null,
  };
}

function readEvidence(path, target, job, options, fixtureDigest, testDate) {
  if (path === null)
    return { evidence: null, receipt: null, reason: "no route receipt was supplied" };
  const evidence = requireRecord(
    readJson(path, `route evidence for ${target.id}`),
    `route evidence for ${target.id}`,
  );
  try {
    requireExactKeys(evidence, EVIDENCE_FIELDS, `route evidence for ${target.id}`);
    if (evidence.schemaVersion !== 1 || evidence.ticket !== "P4-02") {
      throw new Error("route receipt schema or ticket is invalid");
    }
    if (evidence.targetId !== target.id || evidence.jobId !== job.id) {
      throw new Error("route receipt target/job binding is invalid");
    }
    if (evidence.platform !== target.platform || evidence.architecture !== target.architecture) {
      throw new Error("route receipt platform or architecture binding is invalid");
    }
    if (evidence.route !== target.route) throw new Error("route receipt route binding is invalid");
    requireString(evidence.workerId, `route evidence ${target.id}.workerId`);
    if (!RECEIPT_ID_PATTERN.test(evidence.workerId))
      throw new Error("route worker identity is invalid");
    requireString(evidence.receiptId, `route evidence ${target.id}.receiptId`);
    if (!RECEIPT_ID_PATTERN.test(evidence.receiptId))
      throw new Error("route receipt identity is invalid");
    requireDate(evidence.observedAt, `route evidence ${target.id}.observedAt`);
    requireString(evidence.source, `route evidence ${target.id}.source`);
    return {
      evidence: trustedAttestation(evidence, target, job, options, fixtureDigest, testDate),
      receipt: structuredClone(evidence),
      reason: "verified controlled-probe attestation",
    };
  } catch (error) {
    return {
      evidence: null,
      receipt: null,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function jobResult(job, targetRows) {
  const supportedTargets = targetRows
    .filter((target) => target.status === "available")
    .map((target) => target.id);
  const status = supportedTargets.length > 0 ? "available" : "conditional";
  return {
    id: job.id,
    tier: job.tier,
    kind: job.kind,
    status,
    routeObserved: supportedTargets.length > 0,
    supportedTargets,
    reason:
      status === "available"
        ? "at least one release target has exact route evidence"
        : "no release target has exact PTY/ConPTY/multiplexer route evidence",
    nextCommand: status === "available" ? "none" : job.nextCommand,
    command: job.command,
  };
}

function releaseRows(
  targets,
  jobs,
  witnessLock,
  probes,
  evidencePathByTarget,
  options,
  fixtureDigest,
  testDate,
) {
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const witnessById = new Map(witnessLock.witnesses.map((witness) => [witness.id, witness]));
  const probeById = new Map(probes.map((probe) => [probe.id, probe]));
  return targets.map((target) => {
    const job = jobById.get(target.job);
    const witness = witnessById.get(target.witness);
    if (job === undefined || witness === undefined)
      throw new Error(`release target ${target.id} is not resolvable`);
    const evidenceResult = readEvidence(
      evidencePathByTarget.get(target.id) ?? null,
      target,
      job,
      options,
      fixtureDigest,
      testDate,
    );
    const evidence = evidenceResult.evidence;
    const receipt = evidenceResult.receipt;
    const routeStatus = evidence === null ? "conditional" : "available";
    const parserProbe = probeById.get(witness.id);
    const parserStatus =
      witness.availability === "available" && parserProbe?.status === "passed"
        ? "available"
        : "conditional";
    const status =
      routeStatus === "available" && parserStatus === "available" ? "available" : "conditional";
    return {
      id: target.id,
      platform: target.platform,
      architecture: target.architecture,
      route: target.route,
      job: target.job,
      witness: target.witness,
      status,
      reason:
        status === "available"
          ? "exact target route and parser witness admission conditions are satisfied"
          : routeStatus !== "available"
            ? `dedicated ${target.platform} ${target.architecture} ${target.route} route evidence is not admitted: ${evidenceResult.reason}`
            : `parser witness ${target.witness} is ${parserStatus}: ${parserProbe?.reason ?? witness.reason ?? "probe did not pass"}`,
      parser: parserStatus,
      parserProbe: parserProbe?.status ?? "unavailable",
      parserProbeReason: parserProbe?.reason ?? null,
      routeEvidence: routeStatus,
      attestationStatus: evidence?.attestationStatus ?? "unavailable",
      testOnly: witness.testOnly,
      nextCommand: status === "available" ? "none" : job.nextCommand,
      evidence:
        evidence === null
          ? null
          : {
              targetId: evidence.targetId,
              jobId: evidence.jobId,
              platform: evidence.platform,
              architecture: evidence.architecture,
              route: evidence.route,
              workerId: evidence.workerId,
              receiptId: evidence.receiptId,
              observedAt: evidence.observedAt,
              attestationStatus: evidence.attestationStatus,
              keyId: evidence.attestation.keyId,
              attestationTrustDigest: evidence.attestationTrustDigest,
              attestationTrustAnchorDigest: evidence.attestationTrustAnchorDigest,
              attestationTrustRootKeyId: evidence.attestationTrustRootKeyId,
              attestationTrustRootDigest: evidence.attestationTrustRootDigest,
            },
      receipt,
    };
  });
}

function releaseMarkdown(rows, witnessLock, testDate) {
  const lines = [
    "# P4-02 release lab matrix",
    "",
    `Test date: ${testDate}`,
    "",
    "This matrix records admission conditions; an installed terminal, parser identity, or host label is not route evidence. Rows stay conditional until a dedicated worker supplies an opened PTY, ConPTY, or multiplexer route.",
    "",
    "## Release targets",
    "",
    "| target | platform | architecture | route | change job | parser witness | parser status | attestation | receipt | status |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.id} | ${row.platform} | ${row.architecture} | ${row.route} | ${row.job} | ${row.witness} | ${row.parser} | ${row.attestationStatus} | ${row.evidence?.receiptId ?? "none"} | ${row.status} |`,
    ),
    "",
    "## Parser witnesses",
    "",
    "| witness | family | version | license | integrity | hash | label | availability |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...witnessLock.witnesses.map(
      (witness) =>
        `| ${witness.id} | ${witness.family} | ${witness.version ?? "unavailable"} | ${witness.license ?? "unavailable"} | ${witness.integrity ?? "unavailable"} | ${witness.hash ?? "unavailable"} | ${witness.label} | ${witness.availability} |`,
    ),
    "",
    "No row is a support claim until its status is `available` with route evidence from the named worker.",
    "",
  ];
  return lines.join("\n");
}

function scheduleEnvelopePayload(envelope) {
  return Object.fromEntries(
    SCHEDULE_ENVELOPE_FIELDS.filter((field) => field !== "signature").map((field) => [
      field,
      envelope[field],
    ]),
  );
}

export function scheduleEnvelopePayloadText(envelope) {
  return canonicalize(scheduleEnvelopePayload(envelope));
}

function scheduleTrustMap(value) {
  if (value instanceof Map) return value;
  if (!isRecord(value)) return new Map();
  return new Map(Object.entries(value));
}

function scheduleWorkflowId(options, trust) {
  if (typeof options.expectedWorkflowId === "string") return options.expectedWorkflowId;
  return typeof trust.workflowId === "string" ? trust.workflowId : undefined;
}

function verifySchedulerEnvelope(schedule, run, validated, options) {
  const envelope = options.schedulerEnvelope;
  if (!isRecord(envelope)) {
    return {
      status: "unavailable",
      reason: options.schedulerInputError ?? "no scheduler envelope was supplied",
    };
  }
  try {
    requireExactKeys(envelope, SCHEDULE_ENVELOPE_FIELDS, "scheduler envelope");
    if (envelope.schemaVersion !== 1 || envelope.algorithm !== "ed25519") {
      throw new Error("scheduler envelope schema or algorithm is unsupported");
    }
    if (envelope.issuer !== SCHEDULE_TRUSTED_ISSUER) {
      throw new Error("scheduler envelope issuer is untrusted");
    }
    if (envelope.scheduleId !== schedule.id || envelope.runId !== run.id) {
      throw new Error("scheduler envelope schedule or run binding is invalid");
    }
    requireString(envelope.uniqueRunId, "scheduler envelope.uniqueRunId");
    const expectedUniqueRunId =
      options.expectedUniqueRunId ?? process.env.SYTUI_SCHEDULER_UNIQUE_RUN_ID;
    if (expectedUniqueRunId !== undefined && envelope.uniqueRunId !== expectedUniqueRunId) {
      throw new Error("scheduler envelope unique run identity is invalid");
    }
    requireString(envelope.workflowId, "scheduler envelope.workflowId");
    requireString(envelope.startedAt, "scheduler envelope.startedAt");
    requireString(envelope.finishedAt, "scheduler envelope.finishedAt");
    const envelopeCommit = requireString(envelope.commit, "scheduler envelope.commit");
    if (!COMMIT_PATTERN.test(envelopeCommit)) {
      throw new Error("scheduler envelope commit is not a full Git commit");
    }
    const commit = expectedCommit(options);
    if (commit === null || envelopeCommit !== commit) {
      throw new Error("scheduler envelope commit is stale or unverifiable");
    }
    const expectedSpecRevision = options.expectedSpecRevision ?? CORE_SPEC_REVISION;
    if (envelope.specRevision !== expectedSpecRevision) {
      throw new Error("scheduler envelope spec revision is stale");
    }
    const expectedFixtureDigest = scheduleFixture(schedule, validated).digest;
    if (
      envelope.fixtureDigest !== run.fixtureDigest ||
      envelope.fixtureDigest !== expectedFixtureDigest ||
      run.fixtureDigest !== expectedFixtureDigest
    ) {
      throw new Error("scheduler envelope fixture digest is stale");
    }
    requireSha256(envelope.evaluatorDigest, "scheduler envelope.evaluatorDigest");
    if (envelope.evaluatorDigest !== scheduleEvaluatorDigest(run)) {
      throw new Error("scheduler envelope evaluator digest is stale");
    }
    requireSha256(envelope.runDigest, "scheduler envelope.runDigest");
    if (envelope.runDigest !== scheduleRunDigest(run)) {
      throw new Error("scheduler envelope run digest is stale");
    }
    const trust = scheduleTrustMap(options.schedulerTrust).get(envelope.keyId);
    if (!isRecord(trust) || typeof trust.publicKey !== "string") {
      throw new Error("scheduler envelope key is not in the trusted registry");
    }
    const workflowId = scheduleWorkflowId(options, trust);
    if (workflowId !== undefined && envelope.workflowId !== workflowId) {
      throw new Error("scheduler envelope workflow binding is invalid");
    }
    if (envelope.status !== run.status)
      throw new Error("scheduler envelope status does not match selected run");
    if (envelope.exitCode !== scheduleExitCode(run.status)) {
      throw new Error("scheduler envelope exit code does not match selected run");
    }
    if (
      !SIGNATURE_PATTERN.test(requireString(envelope.signature, "scheduler envelope.signature"))
    ) {
      throw new Error("scheduler envelope signature is invalid");
    }
    if (options.testOnly !== true && options[CONTROLLED_SCHEDULER_INPUT] !== true) {
      throw new Error("caller-provided scheduler trust is test-only");
    }
    const publicKey = createPublicKey(trust.publicKey);
    if (
      !verify(
        null,
        Buffer.from(scheduleEnvelopePayloadText(envelope)),
        publicKey,
        Buffer.from(envelope.signature, "base64url"),
      )
    ) {
      throw new Error("scheduler envelope signature verification failed");
    }
    return {
      status: "verified",
      reason:
        options[CONTROLLED_SCHEDULER_INPUT] === true
          ? "independently pinned scheduler envelope verified"
          : "test-only trusted scheduler envelope verified",
      trustDigest: options.schedulerTrustDigest ?? null,
      trustAnchorDigest: options.schedulerTrustAnchorDigest ?? null,
      trustRootKeyId: options.schedulerTrustRootKeyId ?? null,
      trustRootDigest: options.schedulerTrustRootDigest ?? null,
      workflowId: envelope.workflowId,
      uniqueRunId: envelope.uniqueRunId,
      envelope,
    };
  } catch (error) {
    return {
      status: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function scheduleExitCode(status) {
  return status === "passed" ? 0 : status === "failed" ? 1 : 2;
}

function withUnsignedScheduleRun(run, unsignedRun) {
  Object.defineProperty(run, UNSIGNED_SCHEDULE_RUN, {
    configurable: false,
    enumerable: false,
    value: unsignedRun,
    writable: false,
  });
  return run;
}

function admitScheduledRun(schedule, validated, run, options) {
  const scheduler = verifySchedulerEnvelope(schedule, run, validated, options);
  if (scheduler.status === "verified") {
    return withUnsignedScheduleRun(
      { ...run, scheduler, exitCode: scheduleExitCode(run.status) },
      run,
    );
  }
  const provenanceBlocker = {
    id: `schedule-provenance:${schedule.id}`,
    scheduleId: schedule.id,
    reason: `scheduled evidence is not admitted: ${scheduler.reason}`,
    nextCommand: schedule.nextCommand,
  };
  const provenanceDisable = {
    capability: `schedule:${schedule.id}:provenance`,
    scheduleId: schedule.id,
    status: "disabled",
    reason: provenanceBlocker.reason,
  };
  return withUnsignedScheduleRun(
    {
      ...run,
      scheduler,
      underlyingStatus: run.status,
      status: "blocked",
      blockers: [...run.blockers, provenanceBlocker],
      capabilityDisables: [...run.capabilityDisables, provenanceDisable],
      nextCommand: schedule.nextCommand,
      exitCode: 2,
    },
    run,
  );
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const directory = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`);
  mkdirSync(directory, { recursive: true });
  try {
    const temporary = join(directory, basename(path));
    writeFileSync(temporary, content);
    renameSync(temporary, path);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function scheduleFixture(schedule, validated) {
  if (schedule.kind === "release-lab") {
    return {
      digest: digestJson({ targets: validated.targets, witnesses: validated.witnesses }),
      entries: validated.targets,
      fixtureKind: "release-matrix",
    };
  }
  if (schedule.kind === "fuzz") {
    return {
      digest: digestJson(validated.fuzz),
      entries: [],
      fixtureKind: "parser-fuzz-corpus",
    };
  }
  return {
    digest: digestJson(validated.adversarial.corpus),
    entries: validated.adversarial.corpus,
    fixtureKind: "adversarial-corpus",
  };
}

function scheduleEvaluatorImplementationDigest() {
  try {
    return sha256Text(readFileSync(SCHEDULE_EVALUATOR_SOURCE));
  } catch {
    return null;
  }
}

function releaseLabExecutorImplementationDigest() {
  try {
    return sha256Text(readFileSync(RELEASE_LAB_EXECUTOR_SOURCE));
  } catch {
    return null;
  }
}

function implementationSources(paths) {
  return paths
    .map((relativePath) => {
      const path = join(ROOT, relativePath);
      if (!existsSync(path)) return null;
      return { path: relativePath, sha256: sha256Text(readFileSync(path)) };
    })
    .filter((source) => source !== null);
}

function runReleaseLabExecutor(routeEvidence = []) {
  const outputDirectory = mkdtempSync(join(tmpdir(), "sytui-release-lab-schedule-"));
  try {
    const routeEvidencePath = join(outputDirectory, "route-evidence.json");
    writeFileSync(routeEvidencePath, `${JSON.stringify(routeEvidence)}\n`);
    const command = [
      RELEASE_LAB_EXECUTOR_SOURCE,
      "--output",
      outputDirectory,
      "--route-evidence",
      routeEvidencePath,
    ];
    const controlledEnvironment = [
      "SYPI_CODING_AGENT_DIR",
      "SYTUI_ROUTE_ATTESTATION_TRUST_PATH",
      "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256",
      "SYTUI_ROUTE_ADMISSION_PATH",
      "SYTUI_ROUTE_ADMISSION_MARKER_PATH",
      "SYTUI_ROUTE_ADMISSION_CONSUMER_COMMAND",
      "SYTUI_ROUTE_ADMISSION_CONSUME_RESPONSE_PATH",
    ];
    const childEnvironment = {
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      HOME: process.env.HOME ?? "/tmp",
      PATH: process.env.PATH ?? "",
      SYPI_OFFLINE: "1",
      TERM: "xterm-256color",
    };
    for (const name of controlledEnvironment) {
      const value = process.env[name];
      if (value !== undefined) childEnvironment[name] = value;
    }
    const result = spawnSync(process.execPath, command, {
      cwd: ROOT,
      encoding: "utf8",
      env: childEnvironment,
      timeout: 120_000,
    });
    const report = readJson(join(outputDirectory, "release-lab-report.json"), "release lab report");
    const evidence = readJson(
      join(outputDirectory, "release-lab-evidence.json"),
      "release lab evidence",
    );
    const failureLog = readJson(
      join(outputDirectory, "release-lab-failure-log.json"),
      "release lab failure log",
    );
    if (result.error !== undefined || result.status === null) {
      const detail =
        result.error?.message ??
        (result.signal === null ? "unknown child-process failure" : `signal ${result.signal}`);
      throw new Error(`release lab executor failed: ${detail}`);
    }
    if (
      result.status !== 0 &&
      (!isRecord(report) || (report.status !== "failed" && report.status !== "conditional"))
    ) {
      throw new Error(`release lab executor exited with status ${result.status}`);
    }
    return { report, evidence, failureLog };
  } finally {
    rmSync(outputDirectory, { force: true, recursive: true });
  }
}

function runFuzzSchedule(schedule, validated, executionCache) {
  const fixture = scheduleFixture(schedule, validated);
  const evaluatorSources = implementationSources(FUZZ_EVALUATOR_SOURCES);
  const evaluatorDigests = evaluatorSources.map((source) => source.sha256);
  const cacheKey = digestJson({
    kind: "fuzz",
    fixtureDigest: fixture.digest,
    evaluatorSources: evaluatorCacheKey(FUZZ_EVALUATOR_SOURCES),
  });
  let report;
  try {
    report = cachedExecution(executionCache, cacheKey, () => runFuzzCorpus(validated.fuzz));
  } catch (error) {
    const reason = `credentialless parser fuzz evaluator was unavailable: ${
      error instanceof Error ? error.message : String(error)
    }`;
    const blocker = {
      id: `schedule-fuzz:${schedule.id}`,
      reason,
      nextCommand: schedule.nextCommand,
    };
    return {
      id: schedule.id,
      tier: schedule.tier,
      kind: schedule.kind,
      cron: schedule.cron,
      timezone: schedule.timezone,
      fixture: schedule.fixture,
      fixtureKind: fixture.fixtureKind,
      fixtureDigest: fixture.digest,
      corpusSize: 0,
      entryDigests: [],
      checks: [
        "fixture-schema",
        "deterministic-seed-generation",
        "credentialless-parser-execution",
        "per-case-input-and-execution-evidence",
      ],
      runner: {
        command: "node scripts/sytui/security-fuzz-case.mjs",
        mode: "credentialless-production-boundary",
        network: false,
        credentials: false,
        installHooks: false,
        status: "blocked",
        implementationDigests: evaluatorDigests,
        implementationSources: evaluatorSources,
      },
      executions: [],
      status: "blocked",
      failures: [],
      blockers: [blocker],
      capabilityDisables: [
        {
          capability: `schedule:${schedule.id}:parser-fuzz`,
          status: "disabled",
          reason,
        },
      ],
      nextCommand: schedule.nextCommand,
    };
  }
  const failures = report.executions
    .filter((execution) => execution.status === "failed")
    .map((execution) => ({
      id: execution.id,
      status: execution.status,
      reason: "parser fuzz outcome did not match its fixture oracle",
      expected: execution.expected,
      observed: execution.observed,
      executionDigest: execution.executionDigest,
    }));
  const blockers = report.executions
    .filter((execution) => execution.status === "blocked")
    .map((execution) => ({
      id: `schedule-fuzz-case:${execution.id}`,
      caseId: execution.id,
      reason: execution.execution.reason,
      nextCommand: schedule.nextCommand,
    }));
  const capabilityDisables = report.executions
    .filter((execution) => execution.status !== "passed")
    .map((execution) => ({
      capability: `schedule:${schedule.id}:${execution.id}`,
      caseId: execution.id,
      status: "disabled",
      reason:
        execution.status === "blocked"
          ? "parser fuzz evaluator unavailable; capability remains disabled"
          : "parser fuzz oracle mismatch; capability remains disabled",
    }));
  return {
    id: schedule.id,
    tier: schedule.tier,
    kind: schedule.kind,
    cron: schedule.cron,
    timezone: schedule.timezone,
    fixture: schedule.fixture,
    fixtureKind: fixture.fixtureKind,
    fixtureDigest: report.fixtureDigest,
    corpusSize: report.corpusSize,
    entryDigests: report.executions.map((execution) => ({
      id: execution.id,
      digest: execution.inputDigest,
    })),
    checks: [
      "fixture-schema",
      "deterministic-seed-generation",
      "credentialless-parser-execution",
      "per-case-input-and-execution-evidence",
      "fixture-oracle-comparison",
    ],
    runner: {
      command: "node scripts/sytui/security-fuzz-case.mjs",
      mode: "credentialless-production-boundary",
      network: false,
      credentials: false,
      installHooks: false,
      status: report.status === "blocked" ? "blocked" : "available",
      implementationDigests: [
        ...new Set([...evaluatorDigests, report.implementationDigest]),
      ].toSorted((left, right) => left.localeCompare(right)),
      implementationSources: evaluatorSources,
    },
    executions: report.executions,
    status: report.status,
    failures,
    blockers,
    capabilityDisables,
    nextCommand: failures.length === 0 && blockers.length === 0 ? "none" : schedule.nextCommand,
  };
}

function runCorpusSchedule(schedule, validated, executionCache) {
  if (schedule.kind === "fuzz") return runFuzzSchedule(schedule, validated, executionCache);
  const fixture = scheduleFixture(schedule, validated);
  const evaluatorSources = implementationSources(ADVERSARIAL_EVALUATOR_SOURCES);
  const evaluatorDigests = evaluatorSources.map((source) => source.sha256);
  const cacheKey = digestJson({
    kind: "adversarial",
    fixtureDigest: fixture.digest,
    evaluatorSources: evaluatorCacheKey(ADVERSARIAL_EVALUATOR_SOURCES),
  });
  const executions = cachedExecution(executionCache, cacheKey, () =>
    fixture.entries.map((entry) => executeSecurityCase(entry, "adversarial-security")),
  );
  const failures = executions
    .filter((execution) => execution.status === "failed")
    .map((execution) => ({
      id: execution.id,
      status: execution.status,
      reason:
        execution.status === "blocked"
          ? "credentialless evaluator was unavailable or could not parse the case"
          : "executed outcome did not match the fixture oracle",
      expected: execution.expected,
      observed: execution.observed,
      executionDigest: execution.executionDigest,
    }));
  const blockers = executions
    .filter((execution) => execution.status === "blocked")
    .map((execution) => ({
      id: `schedule-case:${execution.id}`,
      caseId: execution.id,
      reason: "credentialless parser/security evaluator was unavailable",
      nextCommand: schedule.nextCommand,
    }));
  const capabilityDisables = executions
    .filter((execution) => execution.status !== "passed")
    .map((execution) => ({
      capability: `schedule:${schedule.id}:${execution.id}`,
      caseId: execution.id,
      status: "disabled",
      reason:
        execution.status === "blocked"
          ? "evaluator unavailable; capability remains disabled"
          : "evaluator/oracle mismatch; capability remains disabled",
    }));
  const entryDigests = fixture.entries.map((entry) => ({
    id: entry.id,
    digest: digestJson(entry),
  }));
  return {
    id: schedule.id,
    tier: schedule.tier,
    kind: schedule.kind,
    cron: schedule.cron,
    timezone: schedule.timezone,
    fixture: schedule.fixture,
    fixtureKind: fixture.fixtureKind,
    fixtureDigest: fixture.digest,
    corpusSize: fixture.entries.length,
    entryDigests,
    checks: [
      "fixture-schema",
      "unique-entry-identities",
      "credentialless-parser-execution",
      "credentialless-security-execution",
      "fixture-oracle-comparison",
      "per-case-execution-evidence",
    ],
    runner: {
      command: "node benchmarks/sytui/tier-c-evaluator.mjs",
      mode: "credentialless-production-boundary",
      network: false,
      credentials: false,
      installHooks: false,
      status: executions.every((execution) => execution.status !== "blocked")
        ? "available"
        : "blocked",
      implementationDigests: [
        ...new Set([
          ...evaluatorDigests,
          ...executions
            .map((execution) => execution.execution.implementationDigest)
            .filter((digest) => digest !== null),
        ]),
      ].toSorted((left, right) => left.localeCompare(right)),
      implementationSources: evaluatorSources,
    },
    executions,
    status:
      failures.length > 0
        ? "failed"
        : executions.some((execution) => execution.status === "blocked")
          ? "blocked"
          : "passed",
    failures,
    blockers,
    capabilityDisables,
    nextCommand: failures.length === 0 ? "none" : schedule.nextCommand,
  };
}

function runReleaseSchedule(schedule, validated, rows, options = {}) {
  const fixture = scheduleFixture(schedule, validated);
  const blockers = rows
    .filter((row) => row.status !== "available")
    .map((row) => ({
      id: `release-target:${row.id}`,
      targetId: row.id,
      reason: row.reason,
      nextCommand: row.nextCommand,
    }));
  const capabilityDisables = blockers.map((blocker) => ({
    capability: `route:${blocker.targetId}`,
    targetId: blocker.targetId,
    status: "disabled",
    reason: blocker.reason,
  }));
  const evaluatorSources = implementationSources([
    "benchmarks/sytui/tier-bcd-lab.mjs",
    "scripts/sytui/release-lab-executor.mjs",
  ]);
  const implementationDigests = [
    scheduleEvaluatorImplementationDigest(),
    releaseLabExecutorImplementationDigest(),
    ...evaluatorSources.map((source) => source.sha256),
  ].filter((digest) => digest !== null);
  let releaseLab;
  try {
    const loaded = loadReleaseLabCases();
    const routeEvidence = rows
      .filter((row) => row.status === "available" && row.receipt !== null)
      .map((row) => ({
        targetId: row.id,
        platform: row.platform,
        architecture: row.architecture,
        route: row.route,
        status: row.status,
        receipt: row.receipt,
      }));
    const releaseCacheKey = releaseExecutionCacheKey(fixture.digest, routeEvidence);
    const execution =
      releaseCacheKey === null
        ? runReleaseLabExecutor(routeEvidence)
        : cachedExecution(options.executionCache, releaseCacheKey, () =>
            runReleaseLabExecutor(routeEvidence),
          );
    const report = requireRecord(execution.report, "release lab report");
    const evidence = requireRecord(execution.evidence, "release lab evidence");
    const failureLog = requireRecord(execution.failureLog, "release lab failure log");
    if (report.fixtureDigest !== loaded.fixtureDigest) {
      throw new Error("release lab report fixture digest is stale");
    }
    if (evidence.fixtureDigest !== loaded.fixtureDigest) {
      throw new Error("release lab evidence fixture digest is stale");
    }
    if (report.failClosed !== true || failureLog.failClosed !== true) {
      throw new Error("release lab executor did not produce a fail-closed receipt");
    }
    if (failureLog.status !== report.status) {
      throw new Error("release lab failure log status is stale");
    }
    const cases = requireArray(report.cases, "release lab report cases");
    const evidenceCases = requireArray(evidence.cases, "release lab evidence cases");
    if (cases.length !== evidenceCases.length) {
      throw new Error("release lab evidence case count is stale");
    }
    const caseEvidenceDigests = cases
      .map((item) => {
        const value = requireRecord(item, "release lab report case");
        const caseEvidence = requireRecord(value.evidence, "release lab report case evidence");
        return caseEvidence.implementationDigest;
      })
      .filter((digest) => typeof digest === "string");
    implementationDigests.push(...caseEvidenceDigests);
    releaseLab = {
      command: RELEASE_LAB_EXECUTOR_COMMAND,
      fixture: RELEASE_LAB_EXECUTOR_FIXTURE,
      fixtureDigest: loaded.fixtureDigest,
      report,
      evidence,
      failureLog,
      cases,
      evidenceCases,
      routeEvidenceDigest: digestJson(routeEvidence),
      routeTrustDigest: options.attestationTrustDigest ?? null,
      implementationSources: evaluatorSources,
    };
    const caseFailures = cases
      .filter((item) => item.matrix === "install" && item.match !== true)
      .map((item) => ({
        id: item.id,
        caseId: item.id,
        matrix: item.matrix,
        reason: item.reason,
        expected: item.oracle,
        observed: item.observed,
        evidenceDigest: item.evidenceDigest,
        nextCommand: item.nextCommand,
      }));
    const caseBlockers = cases
      .filter(
        (item) => item.matrix !== "install" && (item.match !== true || item.status !== "passed"),
      )
      .concat(
        cases.filter(
          (item) => item.matrix === "install" && item.match === true && item.status !== "passed",
        ),
      )
      .map((item) => ({
        id: `release-case:${item.id}`,
        caseId: item.id,
        matrix: item.matrix,
        reason: item.reason,
        evidenceDigest: item.evidenceDigest,
        nextCommand: item.nextCommand,
      }));
    const caseDisables = [
      ...caseFailures.map((issue) => ({
        capability: `schedule:${schedule.id}:${issue.id}`,
        caseId: issue.caseId,
        status: "disabled",
        reason: issue.reason,
      })),
      ...caseBlockers.map((issue) => ({
        capability: `schedule:${schedule.id}:${issue.caseId}`,
        caseId: issue.caseId,
        status: "disabled",
        reason: issue.reason,
      })),
    ];
    const failures = caseFailures;
    const allBlockers = [...blockers, ...caseBlockers];
    return {
      id: schedule.id,
      tier: schedule.tier,
      kind: schedule.kind,
      cron: schedule.cron,
      timezone: schedule.timezone,
      fixture: schedule.fixture,
      fixtureKind: fixture.fixtureKind,
      fixtureDigest: fixture.digest,
      corpusSize: fixture.entries.length,
      entryDigests: fixture.entries.map((entry) => ({ id: entry.id, digest: digestJson(entry) })),
      checks: [
        "fixture-schema",
        "target-job-route-bindings",
        "target-specific-route-receipts",
        "release-lab-executor-invocation",
        "release-lab-command-evidence",
        "release-lab-implementation-evidence",
        "release-lab-case-oracle-comparison",
      ],
      runner: {
        command: schedule.command,
        executorCommand: RELEASE_LAB_EXECUTOR_COMMAND,
        mode: "credentialless-production-boundary",
        network: false,
        credentials: false,
        installHooks: false,
        status: failures.length > 0 ? "failed" : allBlockers.length > 0 ? "blocked" : "available",
        implementationDigests: [...new Set(implementationDigests)].toSorted((left, right) =>
          left.localeCompare(right),
        ),
        implementationSources: evaluatorSources,
      },
      releaseLab,
      status: failures.length > 0 ? "failed" : allBlockers.length > 0 ? "blocked" : "passed",
      failures,
      blockers: allBlockers,
      capabilityDisables: [...capabilityDisables, ...caseDisables],
      nextCommand:
        failures.length === 0 && allBlockers.length === 0 ? "none" : schedule.nextCommand,
    };
  } catch (error) {
    const reason = `release lab executor was unavailable: ${
      error instanceof Error ? error.message : String(error)
    }`;
    const executorBlocker = {
      id: `release-executor:${schedule.id}`,
      reason,
      nextCommand: schedule.nextCommand,
    };
    const allBlockers = [...blockers, executorBlocker];
    return {
      id: schedule.id,
      tier: schedule.tier,
      kind: schedule.kind,
      cron: schedule.cron,
      timezone: schedule.timezone,
      fixture: schedule.fixture,
      fixtureKind: fixture.fixtureKind,
      fixtureDigest: fixture.digest,
      corpusSize: fixture.entries.length,
      entryDigests: fixture.entries.map((entry) => ({ id: entry.id, digest: digestJson(entry) })),
      checks: [
        "fixture-schema",
        "target-job-route-bindings",
        "target-specific-route-receipts",
        "release-lab-executor-invocation",
      ],
      runner: {
        command: schedule.command,
        executorCommand: RELEASE_LAB_EXECUTOR_COMMAND,
        mode: "credentialless-production-boundary",
        network: false,
        credentials: false,
        installHooks: false,
        status: "blocked",
        implementationDigests,
        implementationSources: evaluatorSources,
      },
      releaseLab: {
        command: RELEASE_LAB_EXECUTOR_COMMAND,
        fixture: RELEASE_LAB_EXECUTOR_FIXTURE,
        fixtureDigest: null,
        status: "unavailable",
        cases: [],
        implementationSources: evaluatorSources,
      },
      status: "blocked",
      failures: [],
      blockers: allBlockers,
      capabilityDisables: [
        ...capabilityDisables,
        {
          capability: `schedule:${schedule.id}:executor`,
          status: "disabled",
          reason,
        },
      ],
      nextCommand: schedule.nextCommand,
    };
  }
}

export function evaluateScheduledJob(schedule, validated, rows, options = {}) {
  const run =
    schedule.kind === "release-lab"
      ? runReleaseSchedule(schedule, validated, rows, options)
      : runCorpusSchedule(schedule, validated, options.executionCache);
  return { ...run, exitCode: scheduleExitCode(run.status) };
}

export function runScheduledJob(schedule, validated, rows, options = {}) {
  const evaluatedRun =
    options.unsignedRun === undefined
      ? evaluateScheduledJob(schedule, validated, rows, options)
      : requireRecord(options.unsignedRun, "unsigned scheduled run");
  return admitScheduledRun(schedule, validated, evaluatedRun, options);
}

function selectedRunReceiptFields(run) {
  return {
    failures: run.failures.map((failure) => ({ scheduleId: run.id, ...failure })),
    blockers: run.blockers.map((blocker) => ({ scheduleId: run.id, ...blocker })),
    capabilityDisables: run.capabilityDisables.map((disable) => ({
      scheduleId: run.id,
      ...disable,
    })),
  };
}

export function selectedScheduleReceipt(run, validated) {
  const selected = selectedRunReceiptFields(run);
  return {
    schemaVersion: 2,
    ticket: "P4-02",
    testDate: validated.testDate,
    status: run.status,
    failClosed: true,
    runDigest: scheduleRunDigest(run),
    ...selected,
    scheduler: run.scheduler,
    runs: [run],
    nextCommand: run.nextCommand,
  };
}

export function selectedUnsignedScheduleReceipt(run, validated) {
  const unsignedRun = run[UNSIGNED_SCHEDULE_RUN] ?? run;
  return {
    schemaVersion: 1,
    ticket: "P4-02",
    testDate: validated.testDate,
    scheduleId: unsignedRun.id,
    status: unsignedRun.status,
    failClosed: true,
    runDigest: scheduleRunDigest(unsignedRun),
    run: structuredClone(unsignedRun),
  };
}

export function verifyUnsignedScheduleReceipt(receipt, schedule, validated) {
  const value = requireRecord(receipt, "unsigned schedule receipt");
  requireExactKeys(value, SCHEDULE_UNSIGNED_RECEIPT_FIELDS, "unsigned schedule receipt");
  if (value.schemaVersion !== 1 || value.ticket !== "P4-02") {
    throw new Error("unsigned schedule receipt schema or ticket is invalid");
  }
  if (value.testDate !== validated.testDate) {
    throw new Error("unsigned schedule receipt test date is stale");
  }
  if (value.scheduleId !== schedule.id) {
    throw new Error("unsigned schedule receipt schedule binding is invalid");
  }
  if (value.failClosed !== true) throw new Error("unsigned schedule receipt is not fail-closed");
  requireSha256(value.runDigest, "unsigned schedule receipt.runDigest");
  const run = requireRecord(value.run, "unsigned schedule receipt.run");
  if (Object.hasOwn(run, "scheduler") || Object.hasOwn(run, "underlyingStatus")) {
    throw new Error("unsigned schedule receipt contains an admission-mutated run");
  }
  if (run.id !== schedule.id || run.status !== value.status) {
    throw new Error("unsigned schedule receipt run binding is invalid");
  }
  if (run.exitCode !== scheduleExitCode(run.status)) {
    throw new Error("unsigned schedule receipt run exit code is invalid");
  }
  if (value.runDigest !== scheduleRunDigest(run)) {
    throw new Error("unsigned schedule receipt run digest is stale");
  }
  return { status: "verified", runDigest: value.runDigest, run };
}

export function verifySelectedScheduleReceipt(receipt, schedule, validated, options = {}) {
  const value = requireRecord(receipt, "selected schedule receipt");
  requireExactKeys(value, SCHEDULE_RECEIPT_FIELDS, "selected schedule receipt");
  if (value.schemaVersion !== 2 || value.ticket !== "P4-02") {
    throw new Error("selected schedule receipt schema or ticket is invalid");
  }
  if (value.testDate !== validated.testDate) {
    throw new Error("selected schedule receipt test date is stale");
  }
  if (value.failClosed !== true) throw new Error("selected schedule receipt is not fail-closed");
  requireSha256(value.runDigest, "selected schedule receipt.runDigest");
  const runs = requireArray(value.runs, "selected schedule receipt.runs");
  if (runs.length !== 1) throw new Error("selected schedule receipt must contain one run");
  const run = requireRecord(runs[0], "selected schedule receipt.run");
  if (run.id !== schedule.id)
    throw new Error("selected schedule receipt schedule binding is invalid");
  if (value.status !== run.status) throw new Error("selected schedule receipt status is invalid");
  if (run.exitCode !== scheduleExitCode(run.status)) {
    throw new Error("selected schedule receipt exit code is invalid");
  }
  if (value.runDigest !== scheduleRunDigest(run)) {
    throw new Error("selected schedule receipt run digest is stale");
  }
  const expected = selectedRunReceiptFields(run);
  for (const field of ["failures", "blockers", "capabilityDisables"]) {
    if (canonicalize(value[field]) !== canonicalize(expected[field])) {
      throw new Error(`selected schedule receipt ${field} does not match its run`);
    }
  }
  if (value.nextCommand !== run.nextCommand) {
    throw new Error("selected schedule receipt next command is invalid");
  }
  const runScheduler = requireRecord(run.scheduler, "selected schedule receipt.run.scheduler");
  if (!isRecord(value.scheduler) || value.scheduler.status !== runScheduler.status) {
    throw new Error("selected schedule receipt scheduler result is invalid");
  }
  if (runScheduler.status === "verified") {
    const schedulerEnvelope = runScheduler.envelope;
    if (!isRecord(schedulerEnvelope)) {
      throw new Error("selected schedule receipt is missing its scheduler envelope");
    }
    const scheduler = verifySchedulerEnvelope(schedule, run, validated, {
      ...options,
      schedulerEnvelope,
    });
    if (scheduler.status !== "verified") {
      throw new Error(`selected schedule receipt scheduler is not admitted: ${scheduler.reason}`);
    }
  }
  return { status: "verified", runDigest: value.runDigest };
}

function buildScheduledFailureLog(runs, validated) {
  const failures = runs.flatMap((run) =>
    run.failures.map((failure) => ({ scheduleId: run.id, ...failure })),
  );
  const blockers = runs.flatMap((run) =>
    run.blockers.map((blocker) => ({ scheduleId: run.id, ...blocker })),
  );
  const capabilityDisables = runs.flatMap((run) =>
    run.capabilityDisables.map((disable) => ({ scheduleId: run.id, ...disable })),
  );
  const schedulerUnavailable = runs.some((run) => run.scheduler.status !== "verified");
  const status = schedulerUnavailable
    ? "blocked"
    : failures.length > 0
      ? "failed"
      : blockers.length > 0
        ? "blocked"
        : "passed";
  return {
    schemaVersion: 2,
    ticket: "P4-02",
    testDate: validated.testDate,
    status,
    failClosed: true,
    failures,
    blockers,
    capabilityDisables,
    runs,
    nextCommand:
      status === "passed"
        ? "none"
        : "resolve each recorded blocker or failure before enabling the affected capability",
  };
}

export async function buildTierBcdArtifacts(lab, options = {}) {
  const validated = validateTierBcdLab(lab);
  if (options.evidencePathByJob !== undefined) {
    throw new Error("job-level route evidence is unsupported; bind evidence to a release target");
  }
  const evidencePathByTarget = options.evidencePathByTarget ?? new Map();
  if (!(evidencePathByTarget instanceof Map)) {
    throw new Error("evidencePathByTarget must be a Map keyed by release target id");
  }
  const targetIds = new Set(validated.targets.map((target) => target.id));
  for (const targetId of evidencePathByTarget.keys()) {
    if (!targetIds.has(targetId)) {
      throw new Error(`evidencePathByTarget references unknown release target ${targetId}`);
    }
  }
  const lockedWitnesses = [];
  for (const witness of validated.witnessEntries) {
    lockedWitnesses.push(lockWitness(witness));
  }
  const witnessLock = {
    schemaVersion: 1,
    ticket: "P4-02",
    lockRevision: validated.witnesses.lockRevision,
    testDate: validated.testDate,
    witnesses: lockedWitnesses,
  };
  const probes = [];
  for (const witness of lockedWitnesses) {
    probes.push({ id: witness.id, ...(await probeXterm(witness)) });
  }
  const rows = releaseRows(
    validated.targets,
    validated.jobs,
    witnessLock,
    probes,
    evidencePathByTarget,
    {
      ...options,
      expectedSpecRevision: options.expectedSpecRevision ?? CORE_SPEC_REVISION,
    },
    validated.fixtureDigest,
    validated.testDate,
  );
  const rowsByJob = new Map();
  for (const row of rows) {
    const current = rowsByJob.get(row.job) ?? [];
    current.push(row);
    rowsByJob.set(row.job, current);
  }
  const jobs = validated.jobs.map((job) => jobResult(job, rowsByJob.get(job.id) ?? []));
  const schedules =
    options.onlyScheduleId === undefined
      ? validated.schedules
      : validated.schedules.filter((schedule) => schedule.id === options.onlyScheduleId);
  if (options.onlyScheduleId !== undefined && schedules.length !== 1) {
    throw new Error(`unknown scheduled job ${options.onlyScheduleId}`);
  }
  const scheduleRuns = schedules.map((schedule) => {
    const scheduleOptions =
      options.unsignedScheduleId === undefined || options.unsignedScheduleId === schedule.id
        ? options
        : {};
    return runScheduledJob(schedule, validated, rows, scheduleOptions);
  });
  const scheduleFailureLog = buildScheduledFailureLog(scheduleRuns, validated);
  const unsignedScheduleReceipts = scheduleRuns.map((run) =>
    selectedUnsignedScheduleReceipt(run, validated),
  );
  const availableTargets = rows.filter((row) => row.status === "available");
  const tierReport = {
    schemaVersion: 1,
    ticket: "P4-02",
    contractRevision: validated.cases.contractRevision,
    testDate: validated.testDate,
    fixtureDigest: validated.fixtureDigest,
    host: hostObservation(),
    attestationPolicy: {
      required: true,
      algorithm: "ed25519",
      issuer: TRUSTED_ISSUER,
      expectedSpecRevision: options.expectedSpecRevision ?? CORE_SPEC_REVISION,
      expectedCommit: expectedCommit(options) ?? "unavailable",
      trustedKeyCount: controlledRouteTrust(options)?.size ?? 0,
      trustDigest: options.attestationTrustDigest ?? null,
      trustAnchorDigest: options.attestationTrustAnchorDigest ?? null,
      trustRootKeyId: options.attestationTrustRootKeyId ?? CONTROL_PLANE_ROOT_KEY_ID,
      trustRootDigest: options.attestationTrustRootDigest ?? CONTROL_PLANE_ROOT_DIGEST,
      localClaimsRequireTrustedProbe: true,
    },
    changeJobs: jobs,
    schedules: scheduleRuns,
    parserProbes: probes,
    release: {
      targets: rows,
      totalTargets: rows.length,
      availableTargets: availableTargets.length,
      conditionalTargets: rows.filter((row) => row.status === "conditional").length,
    },
    claims: {
      physicalRouteClaims: availableTargets.length,
      supportedCells: availableTargets.length,
      conditionalJobs: jobs.filter((job) => job.status === "conditional").length,
    },
    status: availableTargets.length === rows.length ? "available" : "conditional",
    nextCommand:
      "provision the named route workers, attach evidence, and rerun node scripts/sytui/p4-02-artifacts.mjs",
  };
  return {
    "tier-bcd-report.json": `${JSON.stringify(tierReport, null, 2)}\n`,
    "witness-lock.json": `${JSON.stringify(witnessLock, null, 2)}\n`,
    "release-lab-matrix.md": releaseMarkdown(rows, witnessLock, validated.testDate),
    "scheduled-failure-log.json": `${JSON.stringify(scheduleFailureLog, null, 2)}\n`,
    "scheduled-unsigned-receipts.json": `${JSON.stringify(unsignedScheduleReceipts, null, 2)}\n`,
  };
}

export function writeTierBcdArtifacts(outputDirectory, artifacts) {
  mkdirSync(outputDirectory, { recursive: true });
  for (const [name, content] of Object.entries(artifacts))
    atomicWrite(join(outputDirectory, name), content);
}

function parseArguments(argv) {
  let output = null;
  let check = false;
  let job = null;
  let target = null;
  let schedule = null;
  let evidence = null;
  let routeAttestationTrust = null;
  let schedulerEnvelope = null;
  let schedulerTrust = null;
  let unsignedReceipt = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      check = true;
      continue;
    }
    if (
      argument === "--output" ||
      argument === "--job" ||
      argument === "--target" ||
      argument === "--schedule" ||
      argument === "--evidence" ||
      argument === "--route-trust" ||
      argument === "--route-attestation-trust" ||
      argument === "--scheduler-envelope" ||
      argument === "--scheduler-trust" ||
      argument === "--unsigned-receipt"
    ) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${argument} requires a value`);
      if (argument === "--output") output = resolve(value);
      if (argument === "--job") job = value;
      if (argument === "--target") target = value;
      if (argument === "--schedule") schedule = value;
      if (argument === "--evidence") evidence = resolve(value);
      if (argument === "--route-trust" || argument === "--route-attestation-trust") {
        routeAttestationTrust = resolve(value);
      }
      if (argument === "--scheduler-envelope") schedulerEnvelope = resolve(value);
      if (argument === "--scheduler-trust") schedulerTrust = resolve(value);
      if (argument === "--unsigned-receipt") unsignedReceipt = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown option ${argument}`);
  }
  return {
    output,
    check,
    job,
    target,
    schedule,
    evidence,
    routeAttestationTrust,
    schedulerEnvelope,
    schedulerTrust,
    unsignedReceipt,
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  if (options.job !== null && options.target !== null) {
    throw new Error("--job and --target cannot be used together");
  }
  if (options.evidence !== null && options.target === null) {
    throw new Error("--evidence requires --target; job-level receipts are not accepted");
  }
  if (options.routeAttestationTrust !== null && options.target === null) {
    throw new Error("--route-trust requires --target");
  }
  if (
    (options.schedulerEnvelope !== null || options.schedulerTrust !== null) &&
    options.schedule === null
  ) {
    throw new Error("--scheduler-envelope and --scheduler-trust require --schedule");
  }
  if (options.job !== null) {
    const job = validated.jobs.find((candidate) => candidate.id === options.job);
    if (job === undefined) throw new Error(`unknown Tier B job ${options.job}`);
    const artifacts = await buildTierBcdArtifacts(lab);
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const result = report.changeJobs.find((candidate) => candidate.id === job.id);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result?.status !== "available") process.exitCode = 2;
    return;
  }
  if (options.target !== null) {
    const target = validated.targets.find((candidate) => candidate.id === options.target);
    if (target === undefined) throw new Error(`unknown release target ${options.target}`);
    if (options.evidence === null) throw new Error("--target requires --evidence");
    const routeAttestationOptions = loadControlledRouteAttestationInput({
      trustPath: options.routeAttestationTrust ?? undefined,
    });
    const artifacts = await buildTierBcdArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, options.evidence]]),
      ...routeAttestationOptions,
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const result = report.release.targets.find((candidate) => candidate.id === target.id);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result?.status !== "available") process.exitCode = 2;
    return;
  }
  if (options.schedule !== null) {
    const schedule = validated.schedules.find((candidate) => candidate.id === options.schedule);
    if (schedule === undefined) throw new Error(`unknown scheduled job ${options.schedule}`);
    if (options.output === null) {
      throw new Error("--schedule requires --output so its pass/fail receipt is persisted");
    }
    const schedulerOptions = loadControlledSchedulerInput({
      envelopePath: options.schedulerEnvelope ?? undefined,
      trustPath: options.schedulerTrust ?? undefined,
    });
    const schedulerInputRequested =
      schedulerOptions.schedulerEnvelope !== undefined ||
      schedulerOptions.schedulerInputError !== undefined;
    let unsignedRun;
    let unsignedReceiptPath;
    if (schedulerInputRequested) {
      unsignedReceiptPath =
        options.unsignedReceipt ?? join(options.output, "scheduled-unsigned-receipt.json");
      const unsignedReceipt = readJson(unsignedReceiptPath, "unsigned schedule receipt");
      const verifiedUnsigned = verifyUnsignedScheduleReceipt(unsignedReceipt, schedule, validated);
      unsignedRun = verifiedUnsigned.run;
    }
    const artifacts = await buildTierBcdArtifacts(lab, {
      ...schedulerOptions,
      onlyScheduleId: schedule.id,
      ...(unsignedRun === undefined ? {} : { unsignedRun, unsignedScheduleId: schedule.id }),
    });
    const failureLog = JSON.parse(artifacts["scheduled-failure-log.json"]);
    const run = failureLog.runs.find((candidate) => candidate.id === schedule.id);
    if (run === undefined) throw new Error(`schedule ${schedule.id} did not produce a run receipt`);
    const unsignedReceipts = JSON.parse(artifacts["scheduled-unsigned-receipts.json"]);
    const unsignedReceipt = unsignedReceipts.find(
      (candidate) => candidate.scheduleId === schedule.id,
    );
    if (unsignedReceipt === undefined) {
      throw new Error(`schedule ${schedule.id} did not produce an unsigned run receipt`);
    }
    writeTierBcdArtifacts(options.output, {
      "scheduled-failure-log.json": `${JSON.stringify(selectedScheduleReceipt(run, validated), null, 2)}\n`,
      "scheduled-unsigned-receipt.json": `${JSON.stringify(unsignedReceipt, null, 2)}\n`,
    });
    process.stdout.write(
      `${JSON.stringify({ ...run, persisted: true, output: options.output })}\n`,
    );
    if (run.status !== "passed") process.exitCode = run.exitCode ?? scheduleExitCode(run.status);
    return;
  }
  const artifacts = await buildTierBcdArtifacts(lab);
  if (options.output !== null && !options.check) writeTierBcdArtifacts(options.output, artifacts);
  process.stdout.write(
    `${JSON.stringify({
      ticket: "P4-02",
      output: options.output,
      checkOnly: options.check,
      files: Object.keys(artifacts),
      fixtureDigest: lab.fixtureDigest,
    })}\n`,
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`p4-02: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
