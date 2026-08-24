import { describe, expect, it } from "vitest";

import {
  createDeterministicSoakClock,
  createDeterministicSoakResourceSampler,
  createSoakReceipt,
  runSoakBenchmarks,
  SOAK_WORKLOADS,
  SoakBenchmarkFailure,
  type SoakProvenance,
} from "../src/index.ts";

const provenance: SoakProvenance = {
  artifactHash: "a".repeat(64),
  clock: {
    resolutionMicros: 1,
    source: "injected-monotonic-clock",
    wallClock: "excluded",
  },
  dedicatedHost: false,
  environmentId: "hermetic-test",
  limitations: [],
  resources: { gcObserved: true, source: "injected-resource-sampler" },
  route: { routeHash: "b".repeat(64), routeId: "memory-test" },
  runtime: "Node test",
  sourcePaths: ["packages/sytui-testing/src/soak-benchmarks.ts"],
  timingClaimed: false,
};

function backwardClock(): () => number {
  let reads = 0;
  return () => {
    reads += 1;
    return reads === 1 ? 100 : 50;
  };
}

function options(overrides: Partial<Parameters<typeof runSoakBenchmarks>[0]> = {}) {
  return {
    nowMicros: createDeterministicSoakClock(),
    provenance,
    sampleResources: createDeterministicSoakResourceSampler({
      gcPauseMicros: 0,
      heapUsedBytes: 1,
      rssBytes: 1,
    }),
    samples: 1,
    warmup: 0,
    ...overrides,
  };
}

describe("R1-06 bounded performance and soak harness", () => {
  it("runs every production workload through public package APIs with deterministic evidence", () => {
    const report = runSoakBenchmarks(options());

    expect(report.status).toBe("diagnostic");
    expect(report.thresholdsEnforced).toBe(false);
    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual(
      SOAK_WORKLOADS,
    );
    expect(report.measurements.every((measurement) => measurement.samplesMicros.length === 1)).toBe(
      true,
    );
    expect(
      report.measurements.every(
        (measurement) => measurement.thresholdOutcome === "within-threshold",
      ),
    ).toBe(true);
    expect(
      report.measurements.find((measurement) => measurement.workloadId === "stream-32k")?.metrics
        .retainedItems,
    ).toBe(32_768);
    expect(
      report.measurements.find((measurement) => measurement.workloadId === "virtual-scroll-1m")
        ?.metrics.retainedItems,
    ).toBeLessThanOrEqual(64);
    expect(
      report.measurements.find((measurement) => measurement.workloadId === "large-document")
        ?.metrics.retainedItems,
    ).toBe(1);
  }, 120_000);

  it("keeps a million-row source lazy during scroll and resize storms", () => {
    const report = runSoakBenchmarks({
      ...options(),
      workloads: ["virtual-scroll-1m", "resize-storm"],
    });
    const virtual = report.measurements[0];
    const resize = report.measurements[1];

    expect(virtual?.metrics.sourceCalls).toBeLessThan(1_000);
    expect(virtual?.metrics.retainedItems).toBeLessThanOrEqual(64);
    expect(resize?.metrics.sourceCalls).toBeLessThan(20_000);
    expect(resize?.metrics.retainedItems).toBeLessThanOrEqual(64);
  }, 120_000);

  it("rejects non-monotonic clocks and unbounded resource samples", () => {
    expect(() =>
      runSoakBenchmarks({
        ...options(),
        nowMicros: backwardClock(),
        workloads: ["pointer-flood"],
      }),
    ).toThrow(SoakBenchmarkFailure);
    expect(() =>
      runSoakBenchmarks({
        ...options(),
        sampleResources: () => ({ heapUsedBytes: Number.MAX_SAFE_INTEGER + 1, rssBytes: 1 }),
        workloads: ["pointer-flood"],
      }),
    ).toThrow(SoakBenchmarkFailure);
  });

  it("rejects malformed provenance before starting a workload", () => {
    const malformed = { ...provenance };
    Reflect.deleteProperty(malformed, "route");
    expect(() =>
      runSoakBenchmarks({
        ...options(),
        provenance: malformed,
        workloads: ["pointer-flood"],
      }),
    ).toThrow(/provenance requires/u);
  });

  it("does not turn local diagnostic output into a trusted receipt", () => {
    const report = runSoakBenchmarks(options({ enforceThresholds: true }));

    expect(report.status).toBe("blocked");
    expect(report.thresholdsEnforced).toBe(false);
    expect(() => createSoakReceipt(report)).toThrow(/trusted soak report/u);
  }, 120_000);
});
