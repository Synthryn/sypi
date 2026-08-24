import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  buildReleaseLabArtifacts,
  consumeRouteAdmissionMarker,
  executeReleaseLabCase,
  loadReleaseLabCases,
  routeAttestationDigest,
  routeAdmissionNonceDirectory,
  routeProbeDigest,
  routeReceiptDigest,
  routeSourceDigest,
  sha256Text,
  validateReleaseLabCases,
  verifyRouteAdmission,
  verifyRouteAdmissionMarker,
  writeReleaseLabArtifacts,
} from "./release-lab-executor.mjs";
import { buildReleaseLabReport, routeObservationReceipt } from "./release-lab-report.mjs";

void test("requires an explicit reason for skipped route receipts", () => {
  assert.throws(
    () => routeObservationReceipt(false),
    /route observations require an exact spec revision/u,
  );
  assert.deepEqual(
    routeObservationReceipt(false, " worker evidence was not supplied ", "sytui.core:0.5"),
    {
      status: "skipped",
      state: "unknown",
      physicalRouteClaim: false,
      specRevision: "sytui.core:0.5",
      reason: "worker evidence was not supplied",
    },
  );
  assert.deepEqual(routeObservationReceipt(true, "ignored", "sytui.core:0.5"), {
    status: "observed",
    state: "observed",
    physicalRouteClaim: true,
    specRevision: "sytui.core:0.5",
  });
  assert.throws(
    () => routeObservationReceipt(false, "   ", "sytui.core:0.5"),
    /skipped route observations require a reason/u,
  );
  assert.throws(
    () => routeObservationReceipt(false, "worker evidence was not supplied", "sytui.core:latest"),
    /exact spec revision/u,
  );
});

void test("validates terminal, accessibility, and install release matrices", () => {
  const lab = loadReleaseLabCases();
  const validated = validateReleaseLabCases(lab.cases);

  assert.equal(validated.ticket, "P4-02");
  assert.equal(validated.contractRevision, "sytui.release-lab:0.2");
  assert.equal(validated.specRevision, "sytui.core:0.7");
  assert.equal(validated.cases.length, 16);
  assert.equal(validated.cases.filter((item) => item.matrix === "terminal").length, 9);
  assert.equal(validated.cases.filter((item) => item.matrix === "accessibility").length, 3);
  assert.equal(validated.cases.filter((item) => item.matrix === "install").length, 4);
  assert.deepEqual(validated.executionPolicy, {
    network: false,
    credentials: false,
    installHooks: false,
  });
});

void test("blocks a matching failed execution instead of reporting a pass", () => {
  const lab = loadReleaseLabCases();
  const validated = validateReleaseLabCases(lab.cases);
  const source = validated.cases.find((item) => item.id === "install-no-hooks");
  assert.ok(source);
  const blocker = {
    id: `release-case:${source.id}`,
    caseId: source.id,
    reason: "the install checker failed",
    nextCommand: source.nextCommand,
  };
  const execution = {
    id: source.id,
    matrix: source.matrix,
    kind: source.kind,
    boundary: source.boundary,
    coverage: source.coverage,
    platform: null,
    architecture: null,
    route: null,
    routeClass: null,
    status: "failed",
    oracle: { status: "failed" },
    observed: { status: "failed" },
    match: true,
    reason: blocker.reason,
    nextCommand: source.nextCommand,
    blocker,
    evidenceDigest: "a".repeat(64),
  };
  const report = buildReleaseLabReport(
    validated,
    lab.fixtureDigest,
    [execution],
    new Set([source.coverage]),
  );

  assert.equal(report.status, "failed");
  assert.deepEqual(report.blockers, [blocker]);
  assert.equal(report.failures.length, 0);
  assert.equal(report.nextCommand, source.nextCommand);
  assert.equal(report.coverage[source.coverage].status, "disabled");
});

void test("rejects a release matrix from an unsupported contract revision", () => {
  const lab = loadReleaseLabCases();
  const mutated = structuredClone(lab.cases);
  mutated.contractRevision = "sytui.release-lab:0.3";
  assert.throws(
    () => validateReleaseLabCases(mutated),
    /contractRevision must be sytui\.release-lab:0\.2/u,
  );
});

void test("executes a deterministic fail-closed release matrix with per-case evidence", async () => {
  const lab = loadReleaseLabCases();
  const first = await buildReleaseLabArtifacts(lab);
  const second = await buildReleaseLabArtifacts(lab);
  assert.deepEqual(second, first);

  const report = JSON.parse(first["release-lab-report.json"]);
  const commit = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  assert.equal(report.status, "conditional");
  assert.equal(report.contractRevision, "sytui.release-lab:0.2");
  assert.equal(report.specRevision, "sytui.core:0.7");
  assert.equal(report.claims.physicalRouteClaims, 0);
  assert.equal(report.claims.nativeAccessibilityClaims, 0);
  assert.equal(report.implementationCommit, commit);
  assert.deepEqual(report.outcomes, {
    passed: 3,
    failed: 0,
    blocked: 9,
    skipped: 4,
  });
  assert.ok(report.cases.every((item) => item.evidenceDigest.length === 64));
  assert.ok(report.cases.every((item) => item.evidence.implementationCommit === commit));
  assert.ok(
    report.cases.every(
      (item) =>
        item.outcome === "passed" || item.outcome === "blocked" || item.outcome === "skipped",
    ),
  );
  assert.ok(
    report.cases
      .filter((item) => item.matrix === "terminal")
      .every(
        (item) =>
          item.status === "conditional" &&
          item.match === true &&
          item.observed.routeObserved === false &&
          item.observed.ptyObserved === false &&
          item.observed.physicalClaim === false &&
          item.observed.observation === "unknown" &&
          item.observed.receipt.status === "skipped" &&
          item.observed.receipt.state === "unknown" &&
          item.observed.receipt.physicalRouteClaim === false,
      ),
  );
  for (const id of [
    "terminal-linux-x64-ssh",
    "terminal-linux-x64-proxy",
    "terminal-linux-x64-suspend",
  ]) {
    const routeCase = report.cases.find((item) => item.id === id);
    assert.ok(routeCase);
    assert.equal(routeCase.status, "conditional");
    assert.equal(
      routeCase.routeClass,
      {
        ssh: "ssh",
        proxy: "proxy",
        suspend: "suspend",
      }[routeCase.route],
    );
    assert.equal(routeCase.observed.receipt.status, "skipped");
    assert.equal(routeCase.observed.receipt.state, "unknown");
    assert.equal(routeCase.observed.physicalClaim, false);
  }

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
  assert.equal(install.observed.externalDependencies, 8);
  assert.equal(install.observed.installHooks, false);

  const negative = report.cases.find((item) => item.id === "install-hook-rejection");
  assert.ok(negative);
  assert.equal(negative.status, "passed");
  assert.equal(negative.observed.rejected, true);
  assert.equal(negative.observed.installHooks, true);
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
    assert.equal(unsupported.outcome, "skipped");
    assert.equal(unsupported.match, true);
    assert.equal(unsupported.blocker.caseId, id);
  }
});

void test("does not trust caller-shaped route evidence in a direct case execution", () => {
  const lab = loadReleaseLabCases();
  const item = validateReleaseLabCases(lab.cases).cases.find(
    (candidate) => candidate.id === "terminal-darwin-arm64-pty",
  );
  assert.ok(item);
  const result = executeReleaseLabCase(item, lab.fixtureDigest, lab.cases.executionPolicy, [
    {
      architecture: item.architecture,
      platform: item.platform,
      route: item.route,
      status: "available",
    },
  ]);
  assert.equal(result.status, "conditional");
  assert.equal(result.observed.physicalClaim, false);
  assert.equal(result.observed.observation, "unknown");
  assert.equal(result.observed.receipt.state, "unknown");
});

void test("does not trust a forged verified marker in a direct case execution", () => {
  const lab = loadReleaseLabCases();
  const item = validateReleaseLabCases(lab.cases).cases.find(
    (candidate) => candidate.id === "terminal-darwin-arm64-pty",
  );
  assert.ok(item);
  const result = executeReleaseLabCase(item, lab.fixtureDigest, lab.cases.executionPolicy, [
    {
      architecture: item.architecture,
      platform: item.platform,
      route: item.route,
      status: "available",
      verification: { status: "verified" },
    },
  ]);
  assert.equal(result.status, "conditional");
  assert.equal(result.observed.physicalClaim, false);
  assert.equal(result.observed.observation, "unknown");
  assert.equal(result.observed.receipt.state, "unknown");
});

void test("rejects partial control-plane configuration before route admission", async () => {
  const lab = loadReleaseLabCases();
  const names = [
    "SYTUI_ROUTE_ADMISSION_PATH",
    "SYTUI_ROUTE_ADMISSION_MARKER_PATH",
    "SYTUI_ROUTE_ADMISSION_CONSUMER_COMMAND",
    "SYTUI_ROUTE_ATTESTATION_TRUST_PATH",
    "SYTUI_ROUTE_ATTESTATION_TRUST_SHA256",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) Reflect.deleteProperty(process.env, name);
    process.env.SYTUI_ROUTE_ADMISSION_PATH = "/private/tmp/admission.json";
    await assert.rejects(
      () =>
        buildReleaseLabArtifacts(lab, {
          routeEvidence: [
            {
              targetId: "terminal-darwin-arm64-pty",
              platform: "darwin",
              architecture: "arm64",
              route: "posix-pty",
              status: "available",
              receipt: {},
            },
          ],
        }),
      /control-plane admission configuration is incomplete/u,
    );
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  }
});

void test("derives the release fixture digest instead of trusting a caller pin", async () => {
  const lab = loadReleaseLabCases();
  const forged = { ...lab, fixtureDigest: "f".repeat(64) };
  const artifacts = await buildReleaseLabArtifacts(forged);
  const report = JSON.parse(artifacts["release-lab-report.json"]);
  assert.equal(report.fixtureDigest, lab.fixtureDigest);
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
    const report = JSON.parse(readFileSync(join(output, "release-lab-report.json"), "utf8"));
    const failureLog = JSON.parse(
      readFileSync(join(output, "release-lab-failure-log.json"), "utf8"),
    );
    assert.deepEqual(failureLog.outcomes, report.outcomes);
    assert.equal(failureLog.implementationCommit, report.implementationCommit);
  } finally {
    rmSync(output, { force: true, recursive: true });
  }
});

void test("does not admit a forged route result without a control-plane admission", async () => {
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
  const artifacts = await buildReleaseLabArtifacts(lab, {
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
    // Legacy caller pins are intentionally ignored by the production boundary.
    routeAttestationTrustPath: trustPath,
    routeAttestationTrustDigest: sha256Text(readFileSync(trustPath)),
    routeFixtureDigest: receipt.attestation.fixtureDigest,
    expectedCommit: receipt.attestation.commit,
  });
  const report = JSON.parse(artifacts["release-lab-report.json"]);
  assert.equal(report.claims.physicalRouteClaims, 0);
  assert.equal(
    report.cases.find((item) => item.id === "terminal-darwin-arm64-pty")?.status,
    "conditional",
  );
});

void test("keeps a committed hermetic receipt test-only", async () => {
  const lab = loadReleaseLabCases();
  const receipt = JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-receipt.json",
      ),
    ),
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
    // A registry and freshness values supplied by the caller cannot authorize
    // a committed fixture. Production requires the separately signed,
    // post-probe control-plane admission supplied through the environment.
    routeAttestationTrustPath: "caller-selected-trust.json",
    routeAttestationTrustDigest: "a".repeat(64),
    routeFixtureDigest: receipt.attestation.fixtureDigest,
    expectedCommit: receipt.attestation.commit,
  });
  const report = JSON.parse(artifacts["release-lab-report.json"]);
  const routeCase = report.cases.find((item) => item.id === "terminal-darwin-arm64-pty");
  assert.ok(routeCase);
  assert.equal(routeCase.status, "conditional");
  assert.equal(routeCase.observed.physicalClaim, false);
  assert.equal(report.claims.physicalRouteClaims, 0);
});

void test("rejects a committed route receipt in production CLI mode", () => {
  const root = mkdtempSync(join("/private/tmp", "sytui-release-lab-replay-"));
  try {
    const receiptPath = join(root, "route-receipt.json");
    const output = join(root, "output");
    const receipt = JSON.parse(
      readFileSync(
        resolve(
          import.meta.dirname,
          "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-receipt.json",
        ),
      ),
    );
    writeFileSync(
      receiptPath,
      `${JSON.stringify([
        {
          targetId: receipt.targetId,
          platform: receipt.platform,
          architecture: receipt.architecture,
          route: receipt.route,
          status: "available",
          receipt,
        },
      ])}\n`,
    );
    const result = spawnSync(
      process.execPath,
      [
        resolve(import.meta.dirname, "release-lab-executor.mjs"),
        "--output",
        output,
        "--route-evidence",
        receiptPath,
      ],
      {
        cwd: resolve(import.meta.dirname, "../.."),
        encoding: "utf8",
        env: {
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          HOME: process.env.HOME ?? "/tmp",
          PATH: process.env.PATH ?? "",
          SYPI_OFFLINE: "1",
          TERM: "xterm-256color",
        },
      },
    );
    assert.equal(result.status, 2);
    const report = JSON.parse(readFileSync(join(output, "release-lab-report.json"), "utf8"));
    assert.equal(report.claims.physicalRouteClaims, 0);
    assert.ok(
      report.cases.every((item) => item.matrix !== "terminal" || item.status === "conditional"),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("derives independent canonical digests for route admission bindings", () => {
  const receipt = JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../packages/sytui-testing/test/fixtures/p4-02/control-plane-route-receipt.json",
      ),
    ),
  );
  const receiptDigest = routeReceiptDigest(receipt);
  const attestationDigest = routeAttestationDigest(receipt.attestation);
  const probeDigest = routeProbeDigest(receipt.attestation.probe);
  const sourceDigest = routeSourceDigest(receipt.source);
  assert.match(receiptDigest, /^[a-f0-9]{64}$/u);
  assert.match(attestationDigest, /^[a-f0-9]{64}$/u);
  assert.match(probeDigest, /^[a-f0-9]{64}$/u);
  assert.match(sourceDigest, /^[a-f0-9]{64}$/u);

  const changedProbe = structuredClone(receipt.attestation.probe);
  changedProbe.ptyObserved = false;
  assert.notEqual(routeProbeDigest(changedProbe), probeDigest);
  assert.notEqual(
    routeAttestationDigest({ ...receipt.attestation, probe: changedProbe }),
    attestationDigest,
  );
  assert.notEqual(
    routeReceiptDigest({
      ...receipt,
      attestation: { ...receipt.attestation, probe: changedProbe },
    }),
    receiptDigest,
  );
  assert.notEqual(routeSourceDigest("caller-authored replacement"), sourceDigest);
});

void test("rejects a caller-owned ledger and preserves a marker against delete/replay", () => {
  const root = mkdtempSync(join("/private/tmp", "sytui-route-marker-ledger-"));
  try {
    const markerBytes = Buffer.from('{"signed":"route-marker"}\n');
    const markerPath = join(root, "run-01.route-admission-marker.json");
    writeFileSync(markerPath, markerBytes, { mode: 0o600 });
    const marker = {
      keyId: "sytui-control-plane-root-01",
      nonce: "nonce-0123456789ab",
      runId: "run-01",
      digest: sha256Text(markerBytes),
      commit: "a".repeat(64),
      fixtureDigest: "b".repeat(64),
      trustDigest: "c".repeat(64),
      path: markerPath,
    };
    const admission = { digest: "d".repeat(64) };
    const routeEvidence = [
      {
        targetId: "darwin-arm64-pty",
        receipt: { workerId: "worker-01", receiptId: "receipt-01" },
      },
    ];

    assert.throws(
      () => consumeRouteAdmissionMarker(marker, root, admission, routeEvidence),
      /external principal/u,
    );
    assert.equal(existsSync(markerPath), true);

    const replayPath = join(root, "run-01-replay.route-admission-marker.json");
    writeFileSync(replayPath, markerBytes, { mode: 0o600 });
    assert.throws(
      () =>
        consumeRouteAdmissionMarker({ ...marker, path: replayPath }, root, admission, [
          {
            targetId: "linux-x64-pty",
            receipt: { workerId: "worker-02", receiptId: "receipt-02" },
          },
        ]),
      /external principal/u,
    );
    assert.equal(existsSync(replayPath), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects duplicate admission target IDs before building its lookup map", () => {
  const root = mkdtempSync(join("/private/tmp", "sytui-route-admission-duplicate-"));
  try {
    const target = {
      targetId: "darwin-arm64-pty",
      jobId: "pty-posix",
      platform: "darwin",
      architecture: "arm64",
      route: "posix-pty",
      workerId: "worker-01",
      receiptId: "receipt-01",
      observedAt: "2026-08-20",
      receiptDigest: "a".repeat(64),
      attestationDigest: "b".repeat(64),
      probeDigest: "c".repeat(64),
      sourceDigest: "d".repeat(64),
    };
    const admissionPath = join(root, "run-01.route-admission.json");
    writeFileSync(
      admissionPath,
      `${JSON.stringify({
        schemaVersion: 1,
        algorithm: "ed25519",
        issuer: "sytui-controlled-release-admission",
        keyId: "sytui-control-plane-root-01",
        runId: "run-01",
        commit: "e".repeat(64),
        fixtureDigest: "f".repeat(64),
        trustDigest: "0".repeat(64),
        targets: [target, target],
        signature: "invalid",
      })}\n`,
      { mode: 0o600 },
    );
    assert.throws(
      () => verifyRouteAdmission(admissionPath, "e".repeat(64), "f".repeat(64), "0".repeat(64)),
      /duplicate targetId darwin-arm64-pty/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("derives the route admission state root from the core override", () => {
  const previous = process.env.SYPI_CODING_AGENT_DIR;
  const override = "/private/tmp/sytui-state-override";
  process.env.SYPI_CODING_AGENT_DIR = override;
  try {
    assert.equal(
      routeAdmissionNonceDirectory(),
      join(override, "control-plane", "route-admission-nonces"),
    );
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, "SYPI_CODING_AGENT_DIR");
    else process.env.SYPI_CODING_AGENT_DIR = previous;
  }
});

void test("keeps a malformed route marker available for a corrected admission", () => {
  const root = mkdtempSync(join("/private/tmp", "sytui-route-marker-invalid-"));
  try {
    const markerPath = join(root, "run-01.route-admission-marker.json");
    writeFileSync(markerPath, "{malformed\n", { mode: 0o600 });
    assert.throws(
      () =>
        verifyRouteAdmissionMarker(
          markerPath,
          "a".repeat(64),
          "b".repeat(64),
          "c".repeat(64),
          "d".repeat(64),
        ),
      /Expected property name|Unexpected token|Unexpected end/u,
    );
    assert.equal(existsSync(markerPath), true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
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
