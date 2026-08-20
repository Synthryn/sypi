#!/usr/bin/env node

import assert from "node:assert/strict";
import { test } from "node:test";

import { auditSecurity, collectSecurityInput } from "./check-security.mjs";

const input = collectSecurityInput();

void test("accepts the deterministic corpus, attribution, offline graph, SBOM, and provenance", () => {
  const audit = auditSecurity(input);

  assert.equal(audit.pass, true);
  assert.equal(audit.findings.length, 0);
  assert.equal(audit.packageCount, input.packageManifests.length);
  assert.ok(audit.seedCount >= 12);
  assert.equal(input.sbom.spdxVersion, "SPDX-2.3");
  assert.equal(input.provenance.invocation.network, false);
});

void test("rejects a changed package digest in the SBOM evidence", () => {
  const tampered = structuredClone(input);
  const packageName = tampered.packageManifests[0].manifest.name;
  tampered.sbom.packages[packageName].sha256 = "0".repeat(64);

  const audit = auditSecurity(tampered);

  assert.equal(audit.pass, false);
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-SBOM-MISMATCH"));
});

void test("rejects provenance records bound to stale artifact bytes", () => {
  const tampered = structuredClone(input);
  tampered.provenance.artifacts.license.sha256 = "f".repeat(64);

  const audit = auditSecurity(tampered);

  assert.equal(audit.pass, false);
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-PROVENANCE-MISMATCH"));
});

void test("rejects package lifecycle hooks instead of executing them", () => {
  const tampered = structuredClone(input);
  const packageFile = tampered.packageManifests[0];
  packageFile.manifest.scripts = { postinstall: "node install.js" };

  const audit = auditSecurity(tampered);

  assert.equal(audit.pass, false);
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-INSTALL-HOOK"));
});

void test("rejects a corpus that loses a required class or duplicates an id", () => {
  const tampered = structuredClone(input);
  tampered.corpus.corpus = tampered.corpus.corpus.filter(
    (entry) => entry.class !== "capability-race",
  );
  tampered.corpus.corpus.push({
    ...tampered.corpus.corpus[0],
    id: tampered.corpus.corpus[0].id,
  });

  const audit = auditSecurity(tampered);

  assert.equal(audit.pass, false);
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-CORPUS-COVERAGE"));
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-CORPUS-IDENTITY"));
});

void test("reports attribution removal without mutating the input", () => {
  const tampered = structuredClone(input);
  const before = tampered.rootNoticesText;
  tampered.rootNoticesText = before.replace("Mario Zechner", "removed author");

  const audit = auditSecurity(tampered);

  assert.equal(tampered.rootNoticesText.includes("Mario Zechner"), false);
  assert.equal(input.rootNoticesText.includes("Mario Zechner"), true);
  assert.ok(audit.findings.some((finding) => finding.rule === "SYTUI-NOTICE-MARKER"));
});
