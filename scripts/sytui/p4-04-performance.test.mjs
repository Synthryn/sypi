import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = resolve(ROOT, "scripts/sytui/p4-04-performance.mjs");
const TEST_TMP = realpathSync(tmpdir());
const { createDedicatedEnvironmentManifest } = await import(
  pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js"))
);
const { MIN_TIMING_SAMPLES, NAMED_PERFORMANCE_REQUIRED_WORKLOADS, NAMED_PERFORMANCE_THRESHOLDS } =
  await import(pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js")));
const { sha256Text } = await import(pathToFileURL(join(ROOT, "packages/sytui-spec/dist/index.js")));
const { assertTrustedPerformanceReport } = await import(
  pathToFileURL(join(ROOT, "scripts/sytui/p4-04-performance-admission.mjs"))
);
const { PERFORMANCE_EVIDENCE_FILE, selectEnvironment } = await import(pathToFileURL(SCRIPT));

function timingManifest(environmentCount = 1) {
  const environments = Array.from({ length: environmentCount }, (_, index) => {
    const routeHash = sha256Text(`p4-04-performance-route-${index}`);
    return {
      availability: "available",
      allocator: "V8/Node test allocator",
      dedicatedHost: true,
      environment: {
        architecture: "x64",
        artifactHash: sha256Text(`p4-04-performance-artifact-${index}`),
        clock: "performance.now monotonic; wall clock excluded",
        compiler: "TypeScript native-free reference",
        cpu: "dedicated test cpu",
        environmentId: `linux-x64-dedicated-${index}`,
        memoryBytes: 1_073_741_824,
        os: "linux test",
        powerPolicy: "fixed",
        routeHash,
        runtime: "Node test",
      },
      limitations: [],
      nextCommand: null,
      route: { routeHash, routeId: "headless-memory", topology: "memory" },
      thermalPolicy: "fixed",
      timingGate: true,
      clockMetadata: {
        resolutionMicros: 1,
        source: "monotonic",
        traces: "disabled",
        unit: "microseconds",
        wallClock: "excluded",
      },
    };
  });
  return createDedicatedEnvironmentManifest(environments, {
    availability: "unavailable",
    correctness: "unavailable",
    limitations: ["test host unavailable"],
    nextCommand: "pwsh -NoProfile -File scripts/sytui/p4-04-windows-diagnostics.ps1",
    performance: "unavailable",
    platform: "windows-x64",
    source: "hermetic test capability probe",
  });
}

function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
}

function trustedEnvironment() {
  const environment = selectEnvironment(timingManifest(), null);
  return {
    ...environment,
    architecture: process.arch,
    runtime: `Node ${process.versions.node}`,
  };
}

function trustedReport() {
  const environment = trustedEnvironment();
  const measurements = NAMED_PERFORMANCE_REQUIRED_WORKLOADS.map((workloadId) => {
    const queuePeak = workloadId === "parser-flood" || workloadId === "partial-writer" ? 0 : null;
    const idleFrames = workloadId === "idle" ? 0 : null;
    return {
      workloadId,
      variant: `trusted-${workloadId}`,
      samplesMicros: Array.from({ length: MIN_TIMING_SAMPLES }, () => 1),
      p50Micros: 1,
      p95Micros: 1,
      p99Micros: 1,
      maxMicros: 1,
      cpuSamplesMicros: Array.from({ length: MIN_TIMING_SAMPLES }, () => 1),
      cpuP95Micros: 1,
      cpuMicros: MIN_TIMING_SAMPLES,
      rssBytes: 1,
      queuePeak,
      idleFrames,
      metrics: {
        bytes: 0,
        operations: 1,
        ...(queuePeak === null ? {} : { queuePeak }),
        ...(idleFrames === null ? {} : { idleFrames }),
      },
      correctnessHash: "a".repeat(64),
      threshold: NAMED_PERFORMANCE_THRESHOLDS[workloadId],
      thresholdOutcome: "within-threshold",
    };
  });
  return {
    revision: "0.1",
    dedicatedHost: true,
    thresholdsEnforced: true,
    evidence: {
      artifactHash: environment.artifactHash,
      environmentId: environment.environmentId,
      manifestHash: "b".repeat(64),
      status: "accepted",
    },
    gate: { failures: 0, outcome: "passed", reason: "all named thresholds passed" },
    timing: {
      status: "enforced",
      source: "dedicated-monotonic-clock",
      resources: "process",
    },
    correctnessHash: "c".repeat(64),
    measurements,
  };
}

function trustedValidationOptions() {
  return {
    architecture: process.arch,
    minSamples: MIN_TIMING_SAMPLES,
    runtime: `Node ${process.versions.node}`,
    thresholds: NAMED_PERFORMANCE_THRESHOLDS,
    workloads: NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
  };
}

test("requires one explicit available timing-gated environment", () => {
  assert.throws(
    () => selectEnvironment({ environments: [] }, null),
    /no available timing-gated dedicated environment/u,
  );
  assert.throws(
    () => selectEnvironment(timingManifest(2), null),
    /multiple available timing-gated environments/u,
  );
  const manifest = timingManifest();
  assert.equal(selectEnvironment(manifest, null).environmentId, "linux-x64-dedicated-0");
});

test("fails closed when the dedicated manifest is missing", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-performance-missing-"));
  try {
    const output = join(root, "evidence");
    const result = run(["--", "--manifest", join(root, "missing.json"), "--output", output]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /manifest is missing/u);
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("rejects a self-hashed manifest without a current artifact binding", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-performance-accepted-"));
  try {
    const manifestPath = join(root, "manifest.json");
    const output = join(root, "evidence");
    writeFileSync(manifestPath, `${JSON.stringify(timingManifest(), null, 2)}\n`);
    const result = run(["--", "--manifest", manifestPath, "--output", output]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /independently authenticated control-plane trust root/u);
    assert.equal(existsSync(join(output, PERFORMANCE_EVIDENCE_FILE)), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("admits only complete derived dedicated performance claims", () => {
  assert.doesNotThrow(() =>
    assertTrustedPerformanceReport(
      trustedReport(),
      trustedEnvironment(),
      trustedValidationOptions(),
    ),
  );
});

test("rejects forged resource, idle, queue, runtime, and threshold claims", () => {
  const cases = [
    ["p95", (report) => (report.measurements[0].p95Micros = 2), /timing summary/u],
    ["CPU", (report) => (report.measurements[0].cpuSamplesMicros[0] = 2), /CPU summary/u],
    ["idle", (report) => (report.measurements[9].idleFrames = 1), /idle claim/u],
    ["queue", (report) => (report.measurements[11].queuePeak = null), /queue (?:pressure|claim)/u],
    [
      "threshold",
      (report) => (report.measurements[0].threshold = {}),
      /threshold.*(?:required|not pinned)/u,
    ],
    [
      "runtime",
      (_report, environment) => (environment.runtime = "Node 0.0.0"),
      /runtime is not current/u,
    ],
  ];
  for (const [label, mutate, expected] of cases) {
    const report = trustedReport();
    const environment = trustedEnvironment();
    mutate(report, environment);
    assert.throws(
      () => assertTrustedPerformanceReport(report, environment, trustedValidationOptions()),
      expected,
      label,
    );
  }
});
