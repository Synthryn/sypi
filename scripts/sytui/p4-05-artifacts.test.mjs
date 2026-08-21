import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  bindingObject,
  performanceEvidenceFields,
  sha256Json,
  trustedPerformanceEvidence,
  writeBundle,
} from "./p4-05-artifacts.mjs";

function temporaryDirectory() {
  return mkdtempSync(join(tmpdir(), "sytui-p4-05-artifacts-"));
}

function currentCommit() {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function previousCommit() {
  return execFileSync("git", ["rev-parse", "HEAD^"], { encoding: "utf8" }).trim();
}

function binding(overrides = {}) {
  const spec = JSON.parse(
    readFileSync(new URL("../../spec/sytui/manifest.json", import.meta.url), "utf8"),
  );
  return {
    candidatePaths: ["layout"],
    implementationCommit: currentCommit(),
    implementationId: "immutable-fixture",
    profileId: "fixture-profile",
    routeHash: "c".repeat(64),
    semanticHash: spec.semanticHash,
    semanticInputsHash: "b".repeat(64),
    sourcePaths: ["packages/sytui-testing/src/dirty-equivalence.ts"],
    ...overrides,
  };
}

function evidenceReceipt(boundBinding, overrides = {}) {
  const evidence = [
    {
      class: "sparse",
      cleanCpuMicros: 100,
      cleanMemoryBytes: 1_000,
      cleanP95Micros: 100,
      dirtyCpuMicros: 70,
      dirtyMemoryBytes: 1_000,
      dirtyP95Micros: 70,
      workloadId: "sparse-layout",
    },
  ];
  const receipt = {
    artifactHash: boundBinding.artifactHash,
    evidence: Object.freeze(evidence),
    evidenceCommit: previousCommit(),
    evidenceDigest: sha256Json(evidence),
    implementationCommit: boundBinding.implementationCommit,
    implementationHash: boundBinding.implementationHash,
    schemaVersion: 2,
    ticket: "P4-05",
    ...overrides,
  };
  return receipt;
}

function writeAuthority(root, boundBinding, receipt, overrides = {}) {
  const path = join(root, "evidence-authority.json");
  writeFileSync(
    path,
    `${JSON.stringify({
      accepted: true,
      artifactHash: boundBinding.artifactHash,
      evidenceCommit: receipt.evidenceCommit,
      evidenceDigest: receipt.evidenceDigest,
      implementationCommit: boundBinding.implementationCommit,
      implementationHash: boundBinding.implementationHash,
      schemaVersion: 1,
      ticket: "P4-05",
      ...overrides,
    })}\n`,
  );
  return path;
}

test("binding hashes are derived from immutable source bytes", () => {
  const value = bindingObject(binding());
  assert.match(value.implementationHash, /^[a-f0-9]{64}$/u);
  assert.equal(value.artifactHash, value.implementationHash);
  assert.throws(
    () => bindingObject(binding({ implementationHash: "f".repeat(64) })),
    /implementationHash does not match immutable implementation source bytes/u,
  );
});

test("keeps the conditional path when no trusted performance receipt exists", () => {
  const result = trustedPerformanceEvidence(undefined, null);
  assert.deepEqual(result.entries, []);
  assert.equal(result.authority, null);
});

test("refuses raw performance measurements without an immutable receipt", () => {
  const boundBinding = bindingObject(binding());
  assert.throws(
    () => trustedPerformanceEvidence([{ workloadId: "fabricated" }], boundBinding),
    /raw or unpinned evidence is refused/u,
  );
});

test("accepts evidence only when its independent digest and control-plane authority agree", () => {
  const root = temporaryDirectory();
  try {
    const boundBinding = bindingObject(binding());
    const receipt = evidenceReceipt(boundBinding);
    const authorityPath = writeAuthority(root, boundBinding, receipt);
    const trusted = trustedPerformanceEvidence(receipt, boundBinding, { authorityPath });

    assert.deepEqual(trusted.entries, receipt.evidence);
    assert.equal(trusted.authority?.evidenceCommit, receipt.evidenceCommit);
    assert.equal(trusted.authority?.evidenceDigest, receipt.evidenceDigest);
    assert.deepEqual(performanceEvidenceFields(trusted), {
      performanceEvidenceCommit: receipt.evidenceCommit,
      performanceEvidenceDigest: receipt.evidenceDigest,
    });
    assert.notEqual(receipt.evidenceDigest, boundBinding.artifactHash);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("does not add performance identity to the conditional artifact", () => {
  assert.deepEqual(performanceEvidenceFields({ authority: null, entries: [] }), {});
});

test("rejects changed evidence bytes and stale control-plane authorization", () => {
  const root = temporaryDirectory();
  try {
    const boundBinding = bindingObject(binding());
    const receipt = evidenceReceipt(boundBinding);
    const authorityPath = writeAuthority(root, boundBinding, receipt);
    const changed = {
      ...receipt,
      evidence: [{ ...receipt.evidence[0], dirtyP95Micros: 1 }],
    };
    assert.throws(
      () => trustedPerformanceEvidence(changed, boundBinding, { authorityPath }),
      /digest does not match its workload bytes/u,
    );

    const staleAuthority = { ...receipt, evidenceCommit: previousCommit() };
    const stalePath = writeAuthority(root, boundBinding, receipt, {
      evidenceCommit: `${"a".repeat(39)}b`,
    });
    assert.throws(
      () => trustedPerformanceEvidence(staleAuthority, boundBinding, { authorityPath: stalePath }),
      /not authorized by the control plane/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("writeBundle replaces a bundle as one directory and preserves unrelated files", () => {
  const root = temporaryDirectory();
  const output = join(root, "P4-05");
  try {
    writeFileSync(join(root, "seed"), "seed\n");
    writeBundle(output, {
      "dirty-equivalence-report.json": "old-equivalence\n",
      "value-gate-results.json": "old-value\n",
    });
    writeFileSync(join(output, "entry.json"), "accepted-entry\n");

    writeBundle(output, {
      "dirty-equivalence-report.json": "new-equivalence\n",
      "value-gate-results.json": "new-value\n",
    });

    assert.equal(
      readFileSync(join(output, "dirty-equivalence-report.json"), "utf8"),
      "new-equivalence\n",
    );
    assert.equal(readFileSync(join(output, "value-gate-results.json"), "utf8"), "new-value\n");
    assert.equal(readFileSync(join(output, "entry.json"), "utf8"), "accepted-entry\n");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("writeBundle restores the old bundle when directory installation fails", () => {
  const root = temporaryDirectory();
  const output = join(root, "P4-05");
  try {
    writeBundle(output, {
      "dirty-equivalence-report.json": "old-equivalence\n",
      "value-gate-results.json": "old-value\n",
    });
    const realRename = renameSync;
    let renameCalls = 0;
    assert.throws(
      () =>
        writeBundle(
          output,
          {
            "dirty-equivalence-report.json": "new-equivalence\n",
            "value-gate-results.json": "new-value\n",
          },
          {
            rename(source, target) {
              renameCalls += 1;
              if (renameCalls === 2) throw new Error("injected install failure");
              realRename(source, target);
            },
          },
        ),
      /injected install failure/u,
    );
    assert.equal(
      readFileSync(join(output, "dirty-equivalence-report.json"), "utf8"),
      "old-equivalence\n",
    );
    assert.equal(readFileSync(join(output, "value-gate-results.json"), "utf8"), "old-value\n");
    assert.deepEqual(readdirSync(root), ["P4-05"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
