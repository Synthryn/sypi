import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  buildReleaseLabArtifacts,
  loadReleaseLabCases,
  sha256Text,
  validateReleaseLabCases,
  writeReleaseLabArtifacts,
} from "./release-lab-executor.mjs";

void test("validates terminal, accessibility, and install release matrices", () => {
  const lab = loadReleaseLabCases();
  const validated = validateReleaseLabCases(lab.cases);

  assert.equal(validated.ticket, "P4-02");
  assert.equal(validated.cases.length, 13);
  assert.equal(validated.cases.filter((item) => item.matrix === "terminal").length, 6);
  assert.equal(validated.cases.filter((item) => item.matrix === "accessibility").length, 3);
  assert.equal(validated.cases.filter((item) => item.matrix === "install").length, 4);
  assert.deepEqual(validated.executionPolicy, {
    network: false,
    credentials: false,
    installHooks: false,
  });
});

void test("executes a deterministic fail-closed release matrix with per-case evidence", async () => {
  const lab = loadReleaseLabCases();
  const first = await buildReleaseLabArtifacts(lab);
  const second = await buildReleaseLabArtifacts(lab);
  assert.deepEqual(second, first);

  const report = JSON.parse(first["release-lab-report.json"]);
  assert.equal(report.status, "conditional");
  assert.equal(report.claims.physicalRouteClaims, 0);
  assert.equal(report.claims.nativeAccessibilityClaims, 0);
  assert.ok(report.cases.every((item) => item.evidenceDigest.length === 64));
  assert.ok(
    report.cases
      .filter((item) => item.matrix === "terminal")
      .every(
        (item) =>
          item.status === "conditional" &&
          item.match === true &&
          item.observed.routeObserved === false &&
          item.observed.physicalClaim === false,
      ),
  );

  const bridgeFree = report.cases.find((item) => item.id === "accessibility-pty-bridge-free");
  assert.ok(bridgeFree);
  assert.equal(bridgeFree.status, "passed");
  assert.equal(bridgeFree.match, true);
  assert.equal(bridgeFree.observed.bridgeUsed, false);
  assert.equal(bridgeFree.observed.nativeClaim, false);

  const native = report.cases.find((item) => item.id === "accessibility-native-bridge");
  assert.ok(native);
  assert.equal(native.status, "unavailable");
  assert.equal(native.match, true);
  assert.equal(native.blocker.nextCommand.includes("configure"), true);

  const install = report.cases.find((item) => item.id === "install-no-hooks");
  assert.ok(install);
  assert.equal(install.status, "passed");
  assert.equal(install.observed.lifecycleHooks, 0);
  assert.equal(install.observed.externalDependencies, 0);

  const negative = report.cases.find((item) => item.id === "install-hook-rejection");
  assert.ok(negative);
  assert.equal(negative.status, "passed");
  assert.equal(negative.observed.rejected, true);
  assert.equal(negative.observed.securityRule, "SYTUI-INSTALL-HOOK");
  assert.equal(negative.observed.qualityRule, "SYTUI-INSTALL-HOOK");

  for (const id of [
    "accessibility-profile",
    "install-upgrade-recovery",
    "install-packed-install",
  ]) {
    const unsupported = report.cases.find((item) => item.id === id);
    assert.ok(unsupported);
    assert.equal(unsupported.status, "unavailable");
    assert.equal(unsupported.match, true);
    assert.equal(unsupported.blocker.caseId, id);
  }
});

void test("rejects an oracle that would make a physical route claim", () => {
  const lab = loadReleaseLabCases();
  const mutated = structuredClone(lab.cases);
  const route = mutated.cases.find((item) => item.matrix === "terminal");
  assert.ok(route);
  route.oracle.physicalClaim = true;
  assert.throws(
    () => validateReleaseLabCases(mutated),
    /physical route oracle .* must not claim a route/u,
  );
});

void test("writes release artifacts without changing their digests", async () => {
  const lab = loadReleaseLabCases();
  const artifacts = await buildReleaseLabArtifacts(lab);
  const output = mkdtempSync(join("/private/tmp", "sytui-release-lab-test-"));
  try {
    writeReleaseLabArtifacts(output, artifacts);
    assert.equal(
      readFileSync(join(output, "release-lab-report.json"), "utf8"),
      artifacts["release-lab-report.json"],
    );
    assert.equal(
      readFileSync(join(output, "release-lab-evidence.json"), "utf8"),
      artifacts["release-lab-evidence.json"],
    );
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
});

void test("rejects a forged serialized route result at the release boundary", async () => {
  const lab = loadReleaseLabCases();
  const receipt = JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-receipt.json",
      ),
    ),
  );
  const trustPath = resolve(
    import.meta.dirname,
    "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-registry.json",
  );
  const forged = structuredClone(receipt);
  forged.attestation.probe.routeObserved = false;
  await assert.rejects(
    () =>
      buildReleaseLabArtifacts(lab, {
        routeEvidence: [
          {
            targetId: "darwin-arm64-pty",
            platform: "darwin",
            architecture: "arm64",
            route: "posix-pty",
            status: "available",
            receipt: forged,
          },
        ],
        routeAttestationTrustPath: trustPath,
        routeAttestationTrustDigest: sha256Text(readFileSync(trustPath)),
        routeFixtureDigest: receipt.attestation.fixtureDigest,
        expectedCommit: receipt.attestation.commit,
      }),
    /did not observe|signature is invalid/u,
  );
});

void test("admits only a complete signed receipt from the pinned route registry", async () => {
  const lab = loadReleaseLabCases();
  const receipt = JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-receipt.json",
      ),
    ),
  );
  const trustPath = resolve(
    import.meta.dirname,
    "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-registry.json",
  );
  const artifacts = await buildReleaseLabArtifacts(lab, {
    routeEvidence: [
      {
        targetId: "darwin-arm64-pty",
        platform: "darwin",
        architecture: "arm64",
        route: "posix-pty",
        status: "available",
        receipt,
      },
    ],
    routeAttestationTrustPath: trustPath,
    routeAttestationTrustDigest: sha256Text(readFileSync(trustPath)),
    routeFixtureDigest: receipt.attestation.fixtureDigest,
    expectedCommit: receipt.attestation.commit,
  });
  const report = JSON.parse(artifacts["release-lab-report.json"]);
  const routeCase = report.cases.find((item) => item.id === "terminal-darwin-arm64-pty");
  assert.ok(routeCase);
  assert.equal(routeCase.status, "passed");
  assert.equal(routeCase.observed.physicalClaim, true);
  assert.equal(report.claims.physicalRouteClaims, 1);
});

void test("returns conditional cases with exit code 2 and never a local pass", () => {
  const result = spawnSync(
    process.execPath,
    [
      resolve(import.meta.dirname, "release-lab-executor.mjs"),
      "--case-id",
      "terminal-darwin-arm64-pty",
    ],
    { cwd: resolve(import.meta.dirname, "../.."), encoding: "utf8" },
  );
  assert.equal(result.status, 2);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.status, "conditional");
  assert.equal(output.observed.physicalClaim, false);
  assert.equal(output.observed.capabilityDisabled, true);
});
