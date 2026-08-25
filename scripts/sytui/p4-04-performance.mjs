#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  canonicalRoot,
  configuredControlRoot,
  assertExistingPath,
} from "./p4-04-performance-paths.mjs";
import { assertTrustedPerformanceReport } from "./p4-04-performance-admission.mjs";
import { sha256Json, writeEvidence } from "./p4-04-performance-receipt.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CONTROL_ROOT = configuredControlRoot();
const DEFAULT_MANIFEST = join(CONTROL_ROOT, "artifacts", "P4-04", "environment-manifest.json");
const DEFAULT_OUTPUT = join(CONTROL_ROOT, "artifacts", "P4-04", "performance-evidence");
export const PERFORMANCE_EVIDENCE_SCHEMA = 1;
export const PERFORMANCE_EVIDENCE_FILE = "named-performance-evidence.json";
export const PERFORMANCE_EVIDENCE_ADMISSION = Object.freeze({
  enabled: false,
  reason:
    "dedicated performance evidence admission is disabled until an independently authenticated control-plane trust root is provisioned",
});
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const {
  DEDICATED_PERFORMANCE_WORKLOADS,
  MIN_TIMING_SAMPLES,
  NAMED_PERFORMANCE_THRESHOLDS,
  NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
  runNamedPerformanceBenchmarks,
  validateDedicatedEnvironmentManifest,
} = await import(pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js")));

function parseArguments(argv) {
  let manifest = DEFAULT_MANIFEST;
  let output = DEFAULT_OUTPUT;
  let environmentId = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--manifest") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--manifest requires a path");
      }
      manifest = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--output requires an absolute directory");
      }
      output = canonicalRoot(value, "P4-04 performance output root");
      index += 1;
      continue;
    }
    if (argument === "--environment") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--environment requires an identifier");
      }
      environmentId = value;
      index += 1;
      continue;
    }
    if (argument?.startsWith("--") === true) throw new Error(`unknown option ${argument}`);
    throw new Error(`unexpected argument ${argument}`);
  }
  return Object.freeze({ environmentId, manifestPath: manifest, output });
}

function readManifest(path) {
  assertExistingPath(path);
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("manifest must be a JSON object");
    }
    return value;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown parse failure";
    throw new Error(`dedicated environment manifest is unavailable or malformed: ${detail}`, {
      cause: error,
    });
  }
}

function selectEnvironment(manifest, environmentId) {
  if (!Array.isArray(manifest.environments)) {
    throw new Error("dedicated environment manifest has no environments");
  }
  const candidates = manifest.environments.filter(
    (candidate) =>
      candidate?.availability === "available" &&
      candidate?.dedicatedHost === true &&
      candidate?.timingGate === true,
  );
  if (environmentId !== null) {
    const selected = candidates.find((candidate) => candidate.environmentId === environmentId);
    if (selected === undefined) {
      throw new Error(`manifest has no available timing-gated environment ${environmentId}`);
    }
    return selected;
  }
  if (candidates.length !== 1) {
    throw new Error(
      candidates.length === 0
        ? "manifest has no available timing-gated dedicated environment"
        : "manifest has multiple available timing-gated environments; pass --environment",
    );
  }
  return candidates[0];
}

export function createEvidenceReceipt(report, environment) {
  if (!PERFORMANCE_EVIDENCE_ADMISSION.enabled) {
    throw new Error(PERFORMANCE_EVIDENCE_ADMISSION.reason);
  }
  assertTrustedPerformanceReport(report, environment, {
    architecture: process.arch,
    minSamples: MIN_TIMING_SAMPLES,
    runtime: `Node ${process.versions.node}`,
    thresholds: NAMED_PERFORMANCE_THRESHOLDS,
    workloads: NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
  });
  if (
    report.gate.outcome !== "passed" ||
    report.thresholdsEnforced !== true ||
    report.evidence.status !== "accepted"
  ) {
    throw new Error("dedicated performance report did not pass its enforced gate");
  }
  if (
    typeof report.evidence.manifestHash !== "string" ||
    !SHA256_PATTERN.test(report.evidence.manifestHash)
  ) {
    throw new Error("dedicated performance report has no valid manifest hash");
  }
  if (
    typeof report.evidence.artifactHash !== "string" ||
    !SHA256_PATTERN.test(report.evidence.artifactHash) ||
    report.evidence.artifactHash !== environment.artifactHash
  ) {
    throw new Error("dedicated performance report has no current artifact binding");
  }
  const receipt = {
    environment: {
      artifactHash: environment.artifactHash,
      environmentId: environment.environmentId,
      routeHash: environment.routeHash,
      runtime: environment.runtime,
    },
    manifestHash: report.evidence.manifestHash,
    artifactHash: report.evidence.artifactHash,
    requiredWorkloads: [...NAMED_PERFORMANCE_REQUIRED_WORKLOADS],
    report,
    schemaVersion: PERFORMANCE_EVIDENCE_SCHEMA,
    ticket: "P4-04",
  };
  return Object.freeze({ ...receipt, evidenceHash: sha256Json(receipt) });
}

export async function runDedicatedPerformanceEvidence({
  environmentId = null,
  manifestPath = DEFAULT_MANIFEST,
  output = DEFAULT_OUTPUT,
} = {}) {
  const manifest = readManifest(manifestPath);
  try {
    validateDedicatedEnvironmentManifest(manifest);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown manifest validation failure";
    throw new Error(`dedicated environment manifest is invalid: ${detail}`, { cause: error });
  }
  const environment = selectEnvironment(manifest, environmentId);
  if (!PERFORMANCE_EVIDENCE_ADMISSION.enabled) {
    throw new Error(PERFORMANCE_EVIDENCE_ADMISSION.reason);
  }
  const binding = { artifactHash: environment.artifactHash, runtime: environment.runtime };
  const report = await runNamedPerformanceBenchmarks({
    dedicatedEvidence: { binding, environmentId: environment.environmentId, manifest },
    enforceThresholds: true,
    requiredWorkloads: NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
    samples: MIN_TIMING_SAMPLES,
    warmup: 0,
    workloads: DEDICATED_PERFORMANCE_WORKLOADS,
  });
  const receipt = createEvidenceReceipt(report, environment);
  const evidencePath = writeEvidence(output, PERFORMANCE_EVIDENCE_FILE, receipt);
  return Object.freeze({ evidencePath, receipt });
}

function fail(message) {
  process.stderr.write(`p4-04-performance: ${message}\n`);
  process.exitCode = 1;
}

function isMainModule() {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  try {
    const result = await runDedicatedPerformanceEvidence(parseArguments(process.argv.slice(2)));
    process.stdout.write(
      `${JSON.stringify({ evidencePath: result.evidencePath, status: result.receipt.report.gate.outcome })}\n`,
    );
  } catch (error) {
    fail(error instanceof Error ? error.message : "unknown dedicated performance failure");
  }
}

export { canonicalRoot, configuredControlRoot, parseArguments, selectEnvironment, writeEvidence };
