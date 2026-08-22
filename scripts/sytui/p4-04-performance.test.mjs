import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
const { sha256Text } = await import(pathToFileURL(join(ROOT, "packages/sytui-spec/dist/index.js")));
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

test("writes a receipt only after the complete dedicated matrix passes", () => {
  const root = mkdtempSync(join(TEST_TMP, "sytui-p4-04-performance-accepted-"));
  try {
    const manifestPath = join(root, "manifest.json");
    const output = join(root, "evidence");
    writeFileSync(manifestPath, `${JSON.stringify(timingManifest(), null, 2)}\n`);
    const result = run(["--", "--manifest", manifestPath, "--output", output]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "passed");
    const receipt = JSON.parse(readFileSync(join(output, PERFORMANCE_EVIDENCE_FILE), "utf8"));
    assert.equal(receipt.schemaVersion, 1);
    assert.equal(receipt.report.gate.outcome, "passed");
    assert.equal(receipt.report.thresholdsEnforced, true);
    assert.equal(receipt.report.measurements.length, 5);
    assert.ok(
      receipt.report.measurements.every(
        (measurement) =>
          measurement.samplesMicros.length >= 30 &&
          measurement.cpuSamplesMicros.length >= 30 &&
          measurement.metrics.idleFrames === 0 &&
          measurement.queuePeak === 0,
      ),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
