import { generateKeyPairSync, sign, verify as verifySignature } from "node:crypto";

import { describe, expect, it } from "vitest";
import { serializeCanonicalJson, sha256Text } from "@sytui/spec";

import {
  PHYSICAL_ROUTE_MATRIX_REVISION,
  PHYSICAL_ROUTE_TARGETS,
  createPhysicalRouteReceiptBinding,
  runPhysicalRouteMatrix,
  serializePhysicalRouteReceiptPayload,
  serializePhysicalRouteMatrixReport,
  verifyPhysicalRouteReceipt,
  type PhysicalRouteObservation,
  type PhysicalRouteReceipt,
  type PhysicalRouteReceiptVerifier,
  type PhysicalRouteTarget,
} from "../src/index.ts";

const fixtureDigest = "a".repeat(64);
const implementationCommit = "b".repeat(40);
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const verifier: PhysicalRouteReceiptVerifier = Object.freeze({
  issuer: "sytui-test-release",
  keyId: "test-key-01",
  trustAnchor: "test-trust-root",
  trustAnchorDigest: sha256Text("test-trust-root"),
  verifySignature: (payload: string, signature: string): boolean =>
    verifySignature(null, Buffer.from(payload), publicKey, Buffer.from(signature, "base64url")),
});

function receiptFor(
  target: PhysicalRouteTarget,
  capabilities: readonly string[] = target.capabilityRequirements,
): PhysicalRouteReceipt {
  const source = "dedicated route worker";
  const binding = createPhysicalRouteReceiptBinding(
    target,
    { testDate: "2026-08-24", implementationCommit, fixtureDigest },
    capabilities,
  );
  const draft: PhysicalRouteReceipt = {
    schemaVersion: 1,
    revision: PHYSICAL_ROUTE_MATRIX_REVISION,
    status: "verified",
    targetId: target.id,
    route: target.route,
    routeClass: target.routeClass,
    implementationCommit,
    fixtureDigest,
    observedAt: "2026-08-24",
    issuer: verifier.issuer,
    keyId: verifier.keyId,
    trustAnchor: verifier.trustAnchor,
    trustAnchorDigest: verifier.trustAnchorDigest,
    source,
    sourceDigest: sha256Text(source),
    capabilityDigest: digestCapabilities(capabilities),
    evidenceDigest: "c".repeat(64),
    signature: "s".repeat(64),
  };
  const payload = serializePhysicalRouteReceiptPayload(draft, binding);
  const parsed = parsePayload(payload);
  return Object.freeze({
    ...draft,
    evidenceDigest: parsed.evidenceDigest,
    signature: sign(null, Buffer.from(payload), privateKey).toString("base64url"),
  });
}

function parsePayload(payload: string): Readonly<{ readonly evidenceDigest: string }> {
  const evidenceDigest = /"evidenceDigest":"([a-f0-9]{64})"/u.exec(payload)?.[1];
  if (evidenceDigest === undefined) {
    throw new Error("test receipt payload is missing its evidence digest");
  }
  return Object.freeze({ evidenceDigest });
}

function requireReceipt(value: PhysicalRouteReceipt | null): PhysicalRouteReceipt {
  if (value === null) throw new Error("test receipt was not admitted");
  return value;
}

function digestCapabilities(capabilities: readonly string[]): string {
  return sha256Text(serializeCanonicalJson([...capabilities].toSorted()));
}

function observationFor(target: PhysicalRouteTarget): PhysicalRouteObservation {
  const receipt = receiptFor(target);
  const trusted = verifyPhysicalRouteReceipt(
    receipt,
    createPhysicalRouteReceiptBinding(
      target,
      { testDate: "2026-08-24", implementationCommit, fixtureDigest },
      target.capabilityRequirements,
    ),
    verifier,
  );
  if (trusted === null) throw new Error(`could not admit ${target.id} test receipt`);
  return {
    status: "passed",
    capabilities: target.capabilityRequirements,
    receipt: trusted,
    reason: "externally verified worker receipt matched the route capabilities",
  };
}

function targetFor(route: PhysicalRouteTarget["route"]): PhysicalRouteTarget {
  const target = PHYSICAL_ROUTE_TARGETS.find((item) => item.route === route);
  if (target === undefined) throw new Error(`missing ${route} target`);
  return target;
}

function matrixInput(
  observations: Readonly<Record<string, PhysicalRouteObservation>>,
  targets: readonly PhysicalRouteTarget[] = PHYSICAL_ROUTE_TARGETS,
) {
  return {
    testDate: "2026-08-24",
    implementationCommit,
    fixtureDigest,
    targets,
    observations,
  };
}

describe("physical route matrix", () => {
  it("declares every release route and accessibility backend without ambient probing", () => {
    expect(PHYSICAL_ROUTE_TARGETS.map((target) => target.route)).toEqual([
      "posix-pty",
      "posix-pty",
      "conpty",
      "tmux",
      "zellij",
      "screen",
      "ssh",
      "proxy",
      "suspend",
      "termux",
      "at-spi",
      "uia",
      "ax",
    ]);
    const termux = PHYSICAL_ROUTE_TARGETS.find((target) => target.route === "termux");
    expect(termux?.viewport).toEqual({ columns: 20, rows: 8 });
    expect(
      PHYSICAL_ROUTE_TARGETS.filter((target) => target.matrix === "accessibility"),
    ).toHaveLength(3);
  });

  it("keeps missing worker receipts conditional and makes no physical claim", () => {
    const report = runPhysicalRouteMatrix(matrixInput({}));
    expect(report.revision).toBe(PHYSICAL_ROUTE_MATRIX_REVISION);
    expect(report.status).toBe("conditional");
    expect(report.claims.physicalRouteClaims).toBe(0);
    expect(report.claims.accessibilityClaims).toBe(0);
    expect(report.claims.mobileRouteClaims).toBe(0);
    expect(report.cases.every((item) => item.status === "unavailable")).toBe(true);
    expect(report.cases.every((item) => !item.physicalRouteClaim)).toBe(true);
    expect(report.blockers.every((item) => item.nextCommand.length > 0)).toBe(true);
  });

  it("admits only complete capability-gated receipts", () => {
    const observations = Object.fromEntries(
      PHYSICAL_ROUTE_TARGETS.map((target) => [target.id, observationFor(target)]),
    );
    const report = runPhysicalRouteMatrix(matrixInput(observations));
    expect(report.status).toBe("passed");
    expect(report.claims.physicalRouteClaims).toBe(10);
    expect(report.claims.accessibilityClaims).toBe(3);
    expect(report.claims.mobileRouteClaims).toBe(1);
    expect(report.cases.every((item) => item.status === "passed")).toBe(true);
    expect(report.reportDigest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("keeps hash-shaped receipts diagnostic until an external verifier admits them", () => {
    const selected = targetFor("posix-pty");
    const report = runPhysicalRouteMatrix(
      matrixInput(
        {
          [selected.id]: {
            status: "passed",
            capabilities: selected.capabilityRequirements,
            receipt: receiptFor(selected),
            reason: "fixture claims a worker route without release admission",
          },
        },
        [selected],
      ),
    );
    expect(report.status).toBe("conditional");
    expect(report.claims.physicalRouteClaims).toBe(0);
    expect(report.cases[0]?.status).toBe("conditional");
    expect(report.cases[0]?.physicalRouteClaim).toBe(false);
    expect(report.cases[0]?.reason).toContain("externally verified release receipt");
  });

  it("fails closed when a passed receipt omits a required capability", () => {
    const selected = targetFor("termux");
    const observation = observationFor(selected);
    const observations = {
      [selected.id]: { ...observation, capabilities: ["pty", "resize"] },
    };
    const report = runPhysicalRouteMatrix(matrixInput(observations, [selected]));
    expect(report.status).toBe("failed");
    expect(report.cases[0]?.status).toBe("failed");
    expect(report.cases[0]?.physicalRouteClaim).toBe(false);
    expect(report.cases[0]?.missingCapabilities).toContain("phone-sized");
  });

  it("rejects a trusted-looking receipt bound to another commit or fixture", () => {
    const selected = targetFor("posix-pty");
    const observation = observationFor(selected);
    const report = runPhysicalRouteMatrix(
      matrixInput(
        {
          [selected.id]: {
            ...observation,
            receipt: { ...receiptFor(selected), fixtureDigest: "e".repeat(64) },
          },
        },
        [selected],
      ),
    );
    expect(report.status).toBe("conditional");
    expect(report.cases[0]?.physicalRouteClaim).toBe(false);
    expect(report.cases[0]?.reason).toContain("externally verified release receipt");
  });

  it("rejects approved target ids with altered route metadata", () => {
    const selected = targetFor("termux");
    const altered = { ...selected, routeClass: "posix-pty" as const };
    expect(() => runPhysicalRouteMatrix(matrixInput({}, [altered]))).toThrow(
      /physical route matrix target .* is duplicated or not approved/u,
    );
    expect(() =>
      createPhysicalRouteReceiptBinding(
        altered,
        { testDate: "2026-08-24", implementationCommit, fixtureDigest },
        selected.capabilityRequirements,
      ),
    ).toThrow(/physical route receipt target is not approved/u);
  });

  it("does not retain the opaque admission brand when a receipt is copied", () => {
    const selected = targetFor("posix-pty");
    const trusted = observationFor(selected).receipt;
    expect(trusted).not.toBeNull();
    const trustedReceipt = requireReceipt(trusted);
    const report = runPhysicalRouteMatrix(
      matrixInput(
        {
          [selected.id]: {
            status: "passed",
            capabilities: selected.capabilityRequirements,
            receipt: { ...trustedReceipt },
            reason: "copied receipt must remain diagnostic-only",
          },
        },
        [selected],
      ),
    );
    expect(report.status).toBe("conditional");
    expect(report.claims.physicalRouteClaims).toBe(0);
    expect(report.cases[0]?.physicalRouteClaim).toBe(false);
  });

  it("rejects a signature with the wrong pinned trust anchor", () => {
    const selected = targetFor("posix-pty");
    const receipt = receiptFor(selected);
    const admitted = verifyPhysicalRouteReceipt(
      receipt,
      createPhysicalRouteReceiptBinding(
        selected,
        { testDate: "2026-08-24", implementationCommit, fixtureDigest },
        selected.capabilityRequirements,
      ),
      { ...verifier, trustAnchorDigest: "f".repeat(64) },
    );
    expect(admitted).toBeNull();
  });

  it("serializes reports deterministically and records unavailable accessibility backends", () => {
    const selected = targetFor("at-spi");
    const observation: PhysicalRouteObservation = {
      status: "unavailable",
      capabilities: [],
      receipt: null,
      reason: "AT-SPI host is not provisioned on this worker",
    };
    const report = runPhysicalRouteMatrix(matrixInput({ [selected.id]: observation }, [selected]));
    expect(report.cases[0]?.nextCommand).toContain("at-spi");
    expect(serializePhysicalRouteMatrixReport(report)).toBe(
      serializePhysicalRouteMatrixReport(report),
    );
    expect(serializePhysicalRouteMatrixReport(report)).toContain("AT-SPI host is not provisioned");
  });
});
