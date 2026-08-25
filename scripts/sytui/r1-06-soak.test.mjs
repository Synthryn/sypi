import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { localProvenance, parseArguments, runSoakEvidence } = await import("./r1-06-soak.mjs");

test("parses R1-06 diagnostic and enforcement flags without ambient defaults", () => {
  assert.deepEqual(
    parseArguments(["--", "--deterministic", "--enforce", "--output", "/tmp/report.json"]),
    {
      deterministic: true,
      enforce: true,
      manifest: null,
      output: "/tmp/report.json",
    },
  );
  assert.equal(localProvenance(true).clock.source, "injected-monotonic-clock");
  assert.equal(localProvenance(false).clock.source, "process-monotonic-clock");
  assert.equal(
    localProvenance(false).sourcePaths.includes("packages/sytui-testing/src/soak-benchmarks.ts"),
    true,
  );
});

test("writes only bounded diagnostic evidence and marks trusted hardware unavailable", async () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-r1-06-soak-"));
  try {
    const output = join(root, "diagnostic.json");
    const result = await runSoakEvidence({
      deterministic: true,
      enforce: false,
      manifest: null,
      output,
    });
    assert.equal(result.report.status, "diagnostic");
    assert.equal(result.receipt, null);
    assert.equal(result.report.provenance.timingClaimed, false);
    assert.equal(result.report.provenance.dedicatedHost, false);
    assert.equal(existsSync(output), true);
    assert.equal(statSync(output).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(output, "utf8")).ticket, "R1-06");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("keeps deterministic workloads stable across a bounded diagnostic window", async () => {
  const reports = [];
  for (let iteration = 0; iteration < 3; iteration += 1) {
    const result = await runSoakEvidence({
      deterministic: true,
      enforce: false,
      manifest: null,
      output: null,
    });
    reports.push(result.report);
  }
  assert.ok(reports.every((report) => report.status === "diagnostic"));
  assert.ok(
    reports.every((report) =>
      report.measurements.every(
        (measurement) => measurement.thresholdOutcome === "within-threshold",
      ),
    ),
  );
  const fingerprints = reports.map((report) =>
    JSON.stringify({ measurements: report.measurements, workloads: report.workloads }),
  );
  assert.deepEqual(new Set(fingerprints).size, 1);
});

test("refuses an enforcement run and manifest without trusted admission", async () => {
  await assert.rejects(
    () => runSoakEvidence({ deterministic: true, enforce: true, manifest: null, output: null }),
    /trusted timing-gated host|dedicated .*host/u,
  );
  await assert.rejects(
    () =>
      runSoakEvidence({
        deterministic: true,
        enforce: false,
        manifest: "/tmp/fake.json",
        output: null,
      }),
    /independently authenticated dedicated host/u,
  );
});
