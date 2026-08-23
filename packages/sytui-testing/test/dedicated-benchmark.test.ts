import { describe, expect, it, vi } from "vitest";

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

function implementationBinding(value = manifest()) {
  const environmentValue = value.environments[0];
  if (environmentValue === undefined) throw new Error("test manifest has no environment");
  return {
    implementationHash: environmentValue.artifactHash,
    implementationId: "test-reference",
    sourcePaths: [
      "package-lock.json",
      "packages/sytui-testing/src/benchmarks.ts",
      "packages/sytui-testing/src/dedicated-benchmarks.ts",
    ],
  };
}

function caseRunner(workloadId: string, benchmarkCase: { caseId: string; cardinality: number }) {
  const cardinality = benchmarkCase.cardinality;
  return {
    correctness: { workloadId, caseId: benchmarkCase.caseId, cardinality },
    counters: {
      allocations: cardinality + 1,
      bytes: cardinality + 2,
      cellsScanned: cardinality + 3,
      changedCells: cardinality,
      nodesVisited: cardinality + 4,
      queuePeak: Math.min(cardinality, 8),
      writeCalls: cardinality + 5,
    },
    phases: {
      adapter: cardinality,
      admission: cardinality + 1,
      composition: cardinality + 2,
      interaction: cardinality + 3,
      layout: cardinality + 4,
      unicode: cardinality + 5,
    },
  };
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
    const content = first.records.find((record) => record.workloadId === "W06");
    expect(content?.counters.bytes).toBeGreaterThan(1_000_000);
    expect(content?.counters.changedCells).toBeGreaterThan(0);
    expect(content?.counters.nodesVisited).toBeGreaterThan(0);
    expect(content?.counters.queuePeak).toBe(0);
    expect(content?.counters.writeCalls).toBe(12);
  }, 120_000);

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
  }, 120_000);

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
      implementation: implementationBinding(manifest(environment("available", true))),
      manifest: manifest(environment("available", true)),
      samples: MIN_TIMING_SAMPLES,
      warmup: 0,
      caseRunner,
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

  it("runs every canonical case independently instead of duplicating aggregate evidence", () => {
    const timingManifest = manifest(environment("available", true));
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      implementation: implementationBinding(timingManifest),
      manifest: timingManifest,
      samples: MIN_TIMING_SAMPLES,
      warmup: 0,
      caseRunner,
      workloads: ["W01"],
    });
    const record = report.records[0];

    expect(report.status).toBe("available");
    expect(record?.result.status).toBe("available");
    expect(record?.result.samples).toBe(MIN_TIMING_SAMPLES * P4_CASES.W01.length);
    expect(record?.samplesMicros).toHaveLength(MIN_TIMING_SAMPLES * P4_CASES.W01.length);
    expect(record?.timing).toEqual({
      claimed: true,
      source: "dedicated-monotonic-clock",
      status: "enabled",
    });
    expect(record?.caseResults).toHaveLength(P4_CASES.W01.length);
    expect(record?.caseResults.every((caseResult) => caseResult.status === "available")).toBe(true);
    expect(
      record?.caseResults.every(
        (caseResult) => caseResult.samplesMicros.length === MIN_TIMING_SAMPLES,
      ),
    ).toBe(true);
    expect(record?.caseResults.map((caseResult) => caseResult.counters.allocations)).toEqual([
      101, 1_001,
    ]);
    expect(new Set(record?.caseResults.map((caseResult) => caseResult.correctnessHash)).size).toBe(
      P4_CASES.W01.length,
    );
    expect(record?.caseResults.map((caseResult) => caseResult.samplesMicros)).not.toBe(
      record?.caseResults[1]?.samplesMicros,
    );
    expect(
      record?.caseResults.every((caseResult) =>
        Object.values(caseResult.counters).every((counter) => Number.isSafeInteger(counter)),
      ),
    ).toBe(true);
  });

  it("emits complete timing evidence for every timing-gated workload", () => {
    const timingManifest = manifest(environment("available", true));
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      implementation: implementationBinding(timingManifest),
      manifest: timingManifest,
      samples: MIN_TIMING_SAMPLES,
      warmup: 0,
      caseRunner,
    });

    expect(report.status).toBe("available");
    expect(report.records).toHaveLength(P4_WORKLOADS.length);
    for (const record of report.records) {
      expect(record.result.status).toBe("available");
      expect(record.result.samples).toBeGreaterThanOrEqual(MIN_TIMING_SAMPLES);
      expect(record.samplesMicros.length).toBe(record.result.samples);
      expect(record.caseResults).toHaveLength(record.cases.length);
      expect(record.caseResults.every((caseResult) => caseResult.status === "available")).toBe(
        true,
      );
      expect(
        record.caseResults.every(
          (caseResult) => caseResult.samplesMicros.length >= MIN_TIMING_SAMPLES,
        ),
      ).toBe(true);
      expect(record.caseResults.every((caseResult) => caseResult.timing.claimed)).toBe(true);
      expect(record.caseResults.every((caseResult) => caseResult.timing.status === "enabled")).toBe(
        true,
      );
    }
    expect(report.resourceCounters).toHaveLength(P4_WORKLOADS.length);
    for (const resource of report.resourceCounters) {
      expect(resource.caseResources).toHaveLength(resource.cases.length);
      expect(
        resource.caseResources.every((caseResource) =>
          Number.isSafeInteger(caseResource.allocations),
        ),
      ).toBe(true);
      expect(
        resource.caseResources.every((caseResource) => Number.isSafeInteger(caseResource.bytes)),
      ).toBe(true);
      expect(
        resource.caseResources.every((caseResource) =>
          Number.isSafeInteger(caseResource.cellsScanned),
        ),
      ).toBe(true);
      expect(
        resource.caseResources.every((caseResource) =>
          Number.isSafeInteger(caseResource.changedCells),
        ),
      ).toBe(true);
      expect(
        resource.caseResources.every((caseResource) =>
          Number.isSafeInteger(caseResource.nodesVisited),
        ),
      ).toBe(true);
      expect(
        resource.caseResources.every((caseResource) =>
          Number.isSafeInteger(caseResource.queuePeak),
        ),
      ).toBe(true);
      expect(
        resource.caseResources.every((caseResource) =>
          Number.isSafeInteger(caseResource.writeCalls),
        ),
      ).toBe(true);
    }
  });

  it("refuses timing claims without an implementation binding or case runner", () => {
    const timingManifest = manifest(environment("available", true));
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        implementation: {
          ...implementationBinding(timingManifest),
          implementationHash: "f".repeat(64),
        },
        manifest: timingManifest,
        samples: MIN_TIMING_SAMPLES,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow("must match the environment artifactHash");
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        manifest: timingManifest,
        samples: MIN_TIMING_SAMPLES,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow("implementation binding");
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        implementation: implementationBinding(timingManifest),
        manifest: timingManifest,
        samples: MIN_TIMING_SAMPLES,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow("independent case runner");
  });

  it("rejects an invalid RSS sample instead of emitting a synthetic zero", () => {
    const timingManifest = manifest(environment("available", true));
    const memoryUsage = vi.spyOn(process, "memoryUsage").mockReturnValue({
      arrayBuffers: 0,
      external: 0,
      heapTotal: 0,
      heapUsed: 0,
      rss: Number.NaN,
    });
    try {
      expect(() =>
        runDedicatedBenchmarks({
          environmentId: "darwin-arm64-test",
          implementation: implementationBinding(timingManifest),
          manifest: timingManifest,
          samples: MIN_TIMING_SAMPLES,
          warmup: 0,
          caseRunner,
          workloads: ["W00"],
        }),
      ).toThrow("W00/cold-empty-shell returned an invalid RSS sample");
    } finally {
      memoryUsage.mockRestore();
    }
  });

  it("rejects a timing-gated run with insufficient deterministic samples", () => {
    expect(() =>
      runDedicatedBenchmarks({
        environmentId: "darwin-arm64-test",
        implementation: implementationBinding(manifest(environment("available", true))),
        manifest: manifest(environment("available", true)),
        samples: MIN_TIMING_SAMPLES - 1,
        warmup: 0,
        workloads: ["W00"],
      }),
    ).toThrow(`samples must be an integer from ${MIN_TIMING_SAMPLES} through 100`);
  });

  it("keeps host-missing synthetic routes unavailable even on a dedicated manifest", () => {
    const timingManifest = manifest(environment("available", true));
    const report = runDedicatedBenchmarks({
      environmentId: "darwin-arm64-test",
      implementation: implementationBinding(timingManifest),
      manifest: manifest(),
      samples: 1,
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
