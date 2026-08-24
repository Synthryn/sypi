#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, mkdtempSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArguments } from "./r1-06-soak-args.mjs";
export { parseArguments };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ADMISSION = Object.freeze({
  enabled: false,
  reason:
    "trusted soak receipt admission is disabled until an independently authenticated dedicated host is provisioned",
});
const SOURCE_PATHS = Object.freeze([
  "packages/sytui-core/src/render-pipeline.ts",
  "packages/sytui-core/src/virtual-list.ts",
  "packages/sytui-controllers/src/agent-stream.ts",
  "packages/sytui-controllers/src/document-editor.ts",
  "packages/sytui-controllers/src/document-source.ts",
  "packages/sytui-controllers/src/selection.ts",
  "packages/sytui-spec/src/schema-core.ts",
  "packages/sytui-testing/src/index.ts",
  "packages/sytui-testing/src/soak-benchmarks-types.ts",
  "packages/sytui-testing/src/soak-benchmarks-workloads.ts",
  "packages/sytui-testing/src/soak-benchmarks.ts",
]);
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const {
  SOAK_WORKLOADS,
  createSoakReceipt,
  createDeterministicSoakClock,
  createDeterministicSoakResourceSampler,
  runSoakBenchmarks,
} = await import(pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js")));

export function localProvenance(deterministic = false) {
  const artifactHash = sourceArtifactHash();
  const timingSource = deterministic ? "injected-monotonic-clock" : "process-monotonic-clock";
  const resourceSource = deterministic ? "injected-resource-sampler" : "process-memory-usage";
  return Object.freeze({
    artifactHash,
    clock: Object.freeze({
      resolutionMicros: deterministic ? 100 : 1,
      source: timingSource,
      wallClock: "excluded",
    }),
    dedicatedHost: false,
    environmentId: deterministic ? "local-hermetic-diagnostic" : "local-undedicated-diagnostic",
    limitations: Object.freeze([
      "no dedicated timing-gated host is available",
      "latency and memory measurements are diagnostic only",
    ]),
    resources: Object.freeze({ gcObserved: false, source: resourceSource }),
    route: Object.freeze({
      routeHash: digest("headless-memory-soak-route:v1"),
      routeId: "headless-memory-soak",
    }),
    runtime: `Node ${process.versions.node}`,
    sourcePaths: SOURCE_PATHS,
    timingClaimed: false,
  });
}

export function sourceArtifactHash() {
  const inputs = SOURCE_PATHS.map((relativePath) => {
    const path = join(ROOT, relativePath);
    return [relativePath, sha256(readFileSync(path))];
  });
  return digest(JSON.stringify({ inputs }));
}

export async function runSoakEvidence(options = {}) {
  if (options.manifest !== null) throw new Error(ADMISSION.reason);
  const provenance = localProvenance(options.deterministic === true);
  const benchmarkOptions = {
    enforceThresholds: options.enforce === true,
    provenance,
    ...(options.deterministic === true
      ? {
          nowMicros: createDeterministicSoakClock(),
          sampleResources: createDeterministicSoakResourceSampler({
            gcPauseMicros: 0,
            heapUsedBytes: 1,
            rssBytes: 1,
          }),
        }
      : {}),
  };
  const report = runSoakBenchmarks(benchmarkOptions);
  if (options.output !== null) writeJson(options.output, report);
  if (options.enforce === true && report.status !== "passed") {
    throw new Error(report.limitations[0] ?? "trusted soak thresholds did not pass");
  }
  if (report.status === "passed")
    return Object.freeze({ report, receipt: createSoakReceipt(report) });
  return Object.freeze({ report, receipt: null });
}

function writeJson(path, value) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temporaryDirectory = mkdtempSync(join(directory, ".sytui-soak-"));
  const temporaryPath = join(temporaryDirectory, "report.json");
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digest(value) {
  const result = sha256(value);
  if (!SHA256_PATTERN.test(result)) throw new Error("failed to create a SHA-256 provenance digest");
  return result;
}

function isMainModule() {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === resolve(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  try {
    const result = await runSoakEvidence(parseArguments(process.argv.slice(2)));
    process.stdout.write(
      `${JSON.stringify({
        receipt: result.receipt === null ? null : result.receipt.receiptHash,
        status: result.report.status,
        workloads: SOAK_WORKLOADS,
      })}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `r1-06-soak: ${error instanceof Error ? error.message : "unknown failure"}\n`,
    );
    process.exitCode = 1;
  }
}
