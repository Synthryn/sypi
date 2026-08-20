import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildTierBcdArtifacts,
  loadTierBcdLab,
  validateTierBcdLab,
} from "../../benchmarks/sytui/tier-bcd-lab.mjs";

void test("validates change jobs, schedules, and release targets", () => {
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  assert.equal(validated.jobs.length, 5);
  assert.equal(validated.schedules.length, 5);
  assert.equal(validated.targets.length, 6);
  assert.ok(validated.jobs.every((job) => job.trigger.kind === "change"));
  assert.ok(validated.schedules.every((schedule) => schedule.timezone === "UTC"));
});

void test("builds deterministic conditional evidence without terminal support claims", async () => {
  const lab = loadTierBcdLab();
  const first = await buildTierBcdArtifacts(lab);
  const second = await buildTierBcdArtifacts(lab);
  assert.deepEqual(second, first);
  const report = JSON.parse(first["tier-bcd-report.json"]);
  assert.equal(report.claims.physicalRouteClaims, 0);
  assert.equal(report.claims.supportedCells, 0);
  assert.ok(report.changeJobs.every((job) => job.status === "conditional"));
  assert.ok(report.release.targets.every((target) => target.status === "conditional"));
});

void test("locks parser witnesses as test-only and fails closed for uninstalled parsers", async () => {
  const artifacts = await buildTierBcdArtifacts(loadTierBcdLab());
  const lock = JSON.parse(artifacts["witness-lock.json"]);
  assert.deepEqual(
    lock.witnesses.map((witness) => witness.id),
    ["xterm-js-headless", "vt100", "wezterm"],
  );
  assert.ok(lock.witnesses.every((witness) => witness.testOnly === true));
  const xterm = lock.witnesses.find((witness) => witness.id === "xterm-js-headless");
  assert.ok(xterm);
  assert.equal(xterm.version, "6.0.0");
  assert.equal(xterm.license, "MIT");
  assert.match(xterm.hash, /^[a-f0-9]{64}$/u);
  assert.equal(xterm.sha256, xterm.hash);
  for (const id of ["vt100", "wezterm"]) {
    const witness = lock.witnesses.find((candidate) => candidate.id === id);
    assert.ok(witness);
    assert.equal(witness.availability, "conditional");
    assert.equal(witness.version, null);
    assert.equal(witness.license, null);
    assert.equal(witness.hash, null);
    assert.equal(witness.sha256, null);
  }
});

void test("admits only a job backed by explicit route evidence", async () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-02-evidence-"));
  try {
    const evidencePath = join(root, "pty-posix.json");
    writeFileSync(
      evidencePath,
      `${JSON.stringify({
        jobId: "pty-posix",
        platform: "darwin",
        routeObserved: true,
        ptyObserved: true,
        source: "dedicated worker route receipt",
        observedAt: "2026-08-20",
      })}\n`,
    );
    const artifacts = await buildTierBcdArtifacts(loadTierBcdLab(), {
      evidencePathByJob: new Map([["pty-posix", evidencePath]]),
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const job = report.changeJobs.find((candidate) => candidate.id === "pty-posix");
    assert.ok(job);
    assert.equal(job.status, "available");
    assert.equal(job.routeObserved, true);
    assert.equal(report.claims.physicalRouteClaims, 1);
    assert.equal(
      report.release.targets.find((target) => target.id === "darwin-arm64-pty").status,
      "available",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
