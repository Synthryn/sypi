import { describe, expect, it } from "vitest";

import {
  createIntegratedSoakReceipt,
  INTEGRATED_SOAK_BUDGETS,
  INTEGRATED_SOAK_COVERAGE,
  INTEGRATED_SOAK_WORKLOADS,
  integratedSoakReportHash,
  runIntegratedSoak,
  INTEGRATED_SOAK_TRUSTED_ISSUER_FINGERPRINT,
  INTEGRATED_SOAK_TRUSTED_PUBLIC_KEY_DER_BASE64,
  verifyIntegratedSoakReceipt,
  type IntegratedSoakExecution,
  type IntegratedSoakProvenance,
  type IntegratedSoakRunner,
} from "../src/index.ts";

const provenance: IntegratedSoakProvenance = {
  apiSurface: "packed-public-api",
  artifactHash: "a".repeat(64),
  independentAttestation: "required-external",
  limitations: [],
  packageHash: "b".repeat(64),
  route: { routeHash: "c".repeat(64), routeId: "packed-test-route" },
  runtime: "Node test",
  sourcePaths: ["packages/sytui-testing/src/integrated-soak.ts"],
};

const coverage = INTEGRATED_SOAK_COVERAGE;
const incompleteCoverage = coverage.filter(
  (path) => path !== "markdown" && path !== "packed-runApp",
);

function execution(workloadId: IntegratedSoakExecution["workloadId"]): IntegratedSoakExecution {
  return {
    coverage,
    correctness: { workloadId, frame: "stable" },
    events: 4,
    heapUsedBytes: 1,
    inputBytes: 128,
    operations: 8,
    queuePeak: 2,
    retainedItems: 16,
    rssBytes: 1,
    workloadId,
    writes: 3,
  };
}

function runner(): IntegratedSoakRunner {
  return {
    run: (workloadId) => Promise.resolve(execution(workloadId)),
  };
}

function deterministicClock(): () => number {
  let value = 0;
  return () => {
    value += 100;
    return value;
  };
}

describe("integrated R1-06 soak admission", () => {
  it("requires every packed workload and every integrated path", async () => {
    const report = await runIntegratedSoak({
      nowMicros: deterministicClock(),
      provenance,
      runner: runner(),
    });

    expect(report.status).toBe("passed");
    expect(report.trusted).toBe(false);
    expect(report.missingCoverage).toEqual([]);
    expect(report.measurements.map(({ workloadId }) => workloadId)).toEqual(
      INTEGRATED_SOAK_WORKLOADS,
    );
    expect(report.measurements.every(({ withinBudget }) => withinBudget)).toBe(true);
    expect(report.budgets).toEqual(INTEGRATED_SOAK_BUDGETS);
  });

  it("fails closed when a workload omits required coverage", async () => {
    const report = await runIntegratedSoak({
      nowMicros: deterministicClock(),
      provenance,
      runner: {
        run: (workloadId) =>
          Promise.resolve({
            ...execution(workloadId),
            coverage: incompleteCoverage,
          }),
      },
    });

    expect(report.status).toBe("failed");
    expect(report.missingCoverage).toContain("markdown");
    expect(report.missingCoverage).toContain("packed-runApp");
  });

  it("rejects caller-owned and partial receipts", async () => {
    const report = await runIntegratedSoak({
      nowMicros: deterministicClock(),
      provenance,
      runner: runner(),
    });

    expect(() =>
      createIntegratedSoakReceipt(report, {
        algorithm: "ed25519-sha256-report",
        issuerFingerprint: INTEGRATED_SOAK_TRUSTED_ISSUER_FINGERPRINT,
        publicKeyDerBase64: INTEGRATED_SOAK_TRUSTED_PUBLIC_KEY_DER_BASE64,
        reportHash: integratedSoakReportHash(report),
        signatureBase64: "ZmFrZQ==",
      }),
    ).toThrow(/attestation signature/u);
    expect(verifyIntegratedSoakReceipt({ report })).toBe(false);
    expect(verifyIntegratedSoakReceipt({ report, attestation: {} })).toBe(false);
  });
});
