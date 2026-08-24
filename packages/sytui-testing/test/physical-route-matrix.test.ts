import { describe, expect, it } from "vitest";
import { serializeCanonicalJson, sha256Text } from "@sytui/spec";

import {
  PHYSICAL_ROUTE_MATRIX_REVISION,
  PHYSICAL_ROUTE_TARGETS,
  runPhysicalRouteMatrix,
  serializePhysicalRouteMatrixReport,
  type PhysicalRouteObservation,
  type PhysicalRouteReceipt,
  type PhysicalRouteTarget,
} from "../src/index.ts";

const fixtureDigest = "a".repeat(64);
const implementationCommit = "b".repeat(40);

function receiptFor(target: PhysicalRouteTarget): PhysicalRouteReceipt {
  return {
    schemaVersion: 1,
    revision: PHYSICAL_ROUTE_MATRIX_REVISION,
    status: "verified",
    targetId: target.id,
    route: target.route,
    routeClass: target.routeClass,
    implementationCommit,
    fixtureDigest,
    observedAt: "2026-08-24",
    trustDigest: "d".repeat(64),
    source: "dedicated route worker",
    capabilityDigest: digestCapabilities(target.capabilityRequirements),
    evidenceDigest: "c".repeat(64),
  };
}

function digestCapabilities(capabilities: readonly string[]): string {
  return sha256Text(serializeCanonicalJson([...capabilities].toSorted()));
}

function observationFor(target: PhysicalRouteTarget): PhysicalRouteObservation {
  return {
    status: "passed",
    capabilities: target.capabilityRequirements,
    receipt: receiptFor(target),
    reason: "trusted worker receipt matched the route capabilities",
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
    expect(report.status).toBe("failed");
    expect(report.cases[0]?.physicalRouteClaim).toBe(false);
    expect(report.cases[0]?.reason).toContain("no trusted matching receipt");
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
