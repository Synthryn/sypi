import { describe, expect, it } from "vitest";

import { NAMED_PERFORMANCE_WORKLOADS, runNamedPerformanceBenchmarks } from "../src/index.ts";

function stepClock(): () => number {
  let now = 0;
  return (): number => {
    now += 1;
    return now;
  };
}

describe("named TypeScript performance measurements", () => {
  it("runs the fast named matrix without enforcing local timing", async () => {
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      sampleResources: false,
      samples: 1,
      warmup: 0,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      ...NAMED_PERFORMANCE_WORKLOADS,
    ]);
    expect(report).toMatchObject({
      dedicatedHost: false,
      thresholdsEnforced: false,
      timing: {
        resources: "disabled",
        source: "injected-monotonic-clock",
        status: "diagnostic",
      },
    });
    expect(report.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
    for (const measurement of report.measurements) {
      expect(measurement.samplesMicros).toHaveLength(1);
      expect(measurement.p50Micros).toBeGreaterThanOrEqual(0);
      expect(measurement.p95Micros).toBeGreaterThanOrEqual(measurement.p50Micros);
      expect(measurement.p99Micros).toBeGreaterThanOrEqual(measurement.p95Micros);
      expect(measurement.maxMicros).toBeGreaterThanOrEqual(measurement.p99Micros);
      expect(measurement.thresholdOutcome).toBe("within-threshold");
      expect(measurement.cpuMicros).toBe(0);
      expect(measurement.rssBytes).toBe(0);
    }
  }, 30_000);

  it("does not treat unequal default-clock timings as correctness changes", async () => {
    const report = await runNamedPerformanceBenchmarks({
      samples: 2,
      warmup: 0,
      workloads: ["one-cell"],
    });

    expect(report.measurements).toHaveLength(1);
    expect(report.measurements[0]?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
  }, 30_000);

  it("surfaces an over-threshold sample without turning diagnostics green", async () => {
    let now = 0;
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: () => {
        now += 1_000;
        return now;
      },
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["idle"],
    });
    const measurement = report.measurements[0];

    expect(report.thresholdsEnforced).toBe(false);
    expect(measurement).toMatchObject({
      p95Micros: 1_000,
      threshold: { p95Micros: 500 },
      thresholdOutcome: "over-threshold",
    });
  });

  it("proves bounded parser remainder and partial writer progress", async () => {
    const options = {
      nowMicros: stepClock(),
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["parser-flood", "partial-writer"] as const,
    };
    const report = await runNamedPerformanceBenchmarks(options);
    const parser = report.measurements[0];
    const writer = report.measurements[1];

    expect(parser?.metrics).toMatchObject({
      acceptedBytes: 16_384,
      bytes: 16_384,
      remainderBytes: 0,
    });
    expect(parser?.metrics.errors).toBeTypeOf("number");
    expect(parser?.metrics.errors).toBeGreaterThan(0);
    expect(parser?.queuePeak).toBeLessThanOrEqual(2);
    expect(writer?.metrics).toMatchObject({
      acceptedBytes: 1_152,
      bytes: 1_152,
      queuePeak: 2,
    });
    expect(writer?.metrics.writerCalls).toBeTypeOf("number");
    expect(writer?.metrics.writerCalls).toBeGreaterThan(2);
    expect(writer?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
  }, 30_000);

  it("captures process RSS and CPU as diagnostic measurements", async () => {
    const report = await runNamedPerformanceBenchmarks({
      workloads: ["idle"],
      samples: 1,
      warmup: 0,
    });
    const measurement = report.measurements[0];

    expect(report.timing.resources).toBe("process");
    expect(measurement?.cpuMicros).toBeGreaterThanOrEqual(0);
    expect(measurement?.rssBytes).toBeGreaterThan(0);
  });
});
