import { describe, expect, it } from "vitest";

import { sha256Text } from "@sytui/spec";
import {
  createDedicatedEnvironmentManifest,
  DedicatedBenchmarkFailure,
  MIN_TIMING_SAMPLES,
  P4_CASES,
  P4_WORKLOADS,
  P4_VARIANTS,
  runDedicatedBenchmarks,
  validateDedicatedEnvironmentManifest,
} from "../src/index.ts";

const routeHash = sha256Text("p4-04-test-route");
const artifactHash = sha256Text("p4-04-test-artifact");

function environment(
  availability: "available" | "conditional" | "unavailable" = "conditional",
  timingGate = false,
) {
  return {
    availability,
    allocator: "test allocator",
    dedicatedHost: timingGate,
    environment: {
      architecture: "arm64",
      artifactHash,
      clock: "monotonic test clock; wall clock excluded",
      compiler: "TypeScript native-free reference",
      cpu: "test cpu",
      environmentId: "darwin-arm64-test",
      memoryBytes: 16_777_216,
      os: "darwin test",
      powerPolicy: "test power policy",
      routeHash,
      runtime: "Node test",
    },
    limitations: availability === "available" ? [] : ["test host is conditional"],
    nextCommand:
      availability === "available"
        ? null
        : "node scripts/sytui/p4-04-artifacts.mjs -- --manifest dedicated.json",
    route: { routeHash, routeId: "headless-test", topology: "memory host" },
    thermalPolicy: "test thermal policy",
    timingGate,
  };
}

function manifest(host = environment()) {
  return createDedicatedEnvironmentManifest([host], {
    availability: "unavailable",
    correctness: "unavailable",
    limitations: ["Windows host unavailable in the hermetic test"],
    nextCommand: "pwsh -NoProfile -File scripts/sytui/p4-04-windows-diagnostics.ps1",
    performance: "unavailable",
    platform: "windows-x64",
    source: "hermetic test capability probe",
  });
}

describe("P4-04 dedicated benchmark harness", () => {
  it("produces repeatable correctness and bounded records without a timing claim", () => {
    const options = {
      environmentId: "darwin-arm64-test",
      manifest: manifest(),
      samples: 1,
      warmup: 0,
      workloads: ["W00", "W05", "W06", "W10", "W11"] as const,
    };
    const first = runDedicatedBenchmarks(options);
    const second = runDedicatedBenchmarks(options);

    expect(first.status).toBe("conditional");
    expect(first.timingGate).toBe(false);
    expect(first.tracesEnabled).toBe(false);
    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(first.records.map((record) => record.workloadId)).toEqual([
      "W00",
      "W05",
      "W06",
      "W10",
      "W11",
    ]);
    expect(first.records.every((record) => record.result.samples === 0)).toBe(true);
    expect(first.records.every((record) => !record.timing.claimed)).toBe(true);
    expect(first.records.every((record) => record.result.correctnessHash.length === 64)).toBe(true);
  });

  it("returns a blocked W00-W11 result when the selected host is unavailable", () => {
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      manifest: manifest(environment("unavailable")),
      samples: 1,
      warmup: 0,
    });

    expect(report.status).toBe("blocked");
    expect(report.records).toHaveLength(P4_WORKLOADS.length);
    expect(report.records.every((record) => record.result.status === "unavailable")).toBe(true);
    expect(report.records.every((record) => record.result.samples === 0)).toBe(true);
  });

  it("keeps generated W00-W11 records and resources on one route identity", () => {
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      manifest: manifest(),
      samples: 1,
      warmup: 0,
    });

    expect(report.records.map((record) => record.workloadId)).toEqual(P4_WORKLOADS);
    expect(
      report.records.every((record) => record.result.environmentId === report.environmentId),
    ).toBe(true);
    expect(report.records.map((record) => record.variant)).toEqual(
      P4_WORKLOADS.map((workloadId) => P4_VARIANTS[workloadId]),
    );
    expect(report.records.every((record) => record.cases === P4_CASES[record.workloadId])).toBe(
      true,
    );
    expect(report.resourceCounters.map((resource) => resource.workloadId)).toEqual(P4_WORKLOADS);
    expect(
      report.resourceCounters.every((resource) => resource.cases === P4_CASES[resource.workloadId]),
    ).toBe(true);
  });

  it("stops invalid timing manifests before running a workload", () => {
    expect(() => manifest(environment("conditional", true))).toThrow(DedicatedBenchmarkFailure);
    const valid = manifest();
    expect(validateDedicatedEnvironmentManifest(valid).ok).toBe(true);
    expect(Object.isFrozen(valid)).toBe(true);
    expect(Object.isFrozen(valid.environments)).toBe(true);
    expect(validateDedicatedEnvironmentManifest(valid).ok).toBe(true);
    expect(() =>
      validateDedicatedEnvironmentManifest({ ...valid, manifestHash: "0".repeat(64) }),
    ).toThrow("manifest hash does not match pinned metadata");
    expect(() =>
      validateDedicatedEnvironmentManifest({
        ...valid,
        traces: { ...valid.traces, reason: "tampered" },
      }),
    ).toThrow("manifest hash does not match pinned metadata");
  });

  it("stops on a correctness baseline mismatch", () => {
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        expectedCorrectness: { W00: "0".repeat(64) },
        manifest: manifest(),
        samples: 1,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow("correctness hash differs from the pinned baseline");
  });

  it("emits canonical case resources for a timing-gated workload", () => {
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      manifest: manifest(environment("available", true)),
      samples: MIN_TIMING_SAMPLES,
      warmup: 0,
      workloads: ["W00"],
    });
    const record = report.records[0];
    const resources = report.resourceCounters[0];

    expect(report.status).toBe("available");
    expect(record?.result.variant).toBe("empty-shell");
    expect(record?.cases).toEqual(P4_CASES.W00);
    expect(record?.caseResults).toHaveLength(P4_CASES.W00.length);
    expect(record?.result.samples).toBe(MIN_TIMING_SAMPLES);
    expect(record?.samplesMicros).toHaveLength(MIN_TIMING_SAMPLES);
    expect(record?.samplesMicros.every((sample) => sample >= 0)).toBe(true);
    expect(record?.caseResults[0]).toMatchObject({
      caseId: "cold-empty-shell",
      cardinality: 1,
      status: "available",
      samplesMicros: record?.samplesMicros,
      timing: { claimed: true, source: "dedicated-monotonic-clock", status: "enabled" },
    });
    expect(resources?.cases).toEqual(P4_CASES.W00);
    expect(resources?.caseResources).toHaveLength(P4_CASES.W00.length);
  });

  it("rejects duplicated aggregate evidence for multi-case workloads", () => {
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      manifest: manifest(environment("available", true)),
      samples: MIN_TIMING_SAMPLES,
      warmup: 0,
      workloads: ["W01"],
    });
    const record = report.records[0];

    expect(report.status).toBe("conditional");
    expect(record?.result.status).toBe("unavailable");
    expect(record?.result.samples).toBe(0);
    expect(record?.samplesMicros).toEqual([]);
    expect(record?.timing).toEqual({
      claimed: false,
      source: "disabled",
      status: "disabled",
    });
    expect(record?.caseResults).toHaveLength(P4_CASES.W01.length);
    expect(record?.caseResults.every((caseResult) => caseResult.status === "unavailable")).toBe(
      true,
    );
    expect(record?.caseResults.every((caseResult) => caseResult.samplesMicros.length === 0)).toBe(
      true,
    );
    expect(new Set(record?.caseResults.map((caseResult) => caseResult.caseId)).size).toBe(
      P4_CASES.W01.length,
    );
    expect(new Set(record?.caseResults.map((caseResult) => caseResult.correctnessHash)).size).toBe(
      P4_CASES.W01.length,
    );
  });

  it("rejects a timing-gated run with insufficient deterministic samples", () => {
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        manifest: manifest(environment("available", true)),
        samples: MIN_TIMING_SAMPLES - 1,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow(`samples must be an integer from ${MIN_TIMING_SAMPLES} through 100`);
  });

  it("keeps host-missing synthetic routes unavailable even on a dedicated manifest", () => {
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      manifest: manifest(environment("available", true)),
      samples: MIN_TIMING_SAMPLES,
      warmup: 0,
      workloads: ["W05"],
    });
    const record = report.records[0];

    expect(report.status).toBe("conditional");
    expect(record?.result.status).toBe("unavailable");
    expect(record?.result.environmentId).toBe(report.environmentId);
    expect(record?.samplesMicros).toEqual([]);
    expect(record?.caseResults.every((caseResult) => caseResult.status === "unavailable")).toBe(
      true,
    );
  });
});
