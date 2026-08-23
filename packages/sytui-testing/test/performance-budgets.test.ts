import { describe, expect, it } from "vitest";

import { sha256Text } from "@sytui/spec";
import {
  assertNamedPerformanceGate,
  createDedicatedEnvironmentManifest,
  DEDICATED_PERFORMANCE_WORKLOADS,
  MIN_TIMING_SAMPLES,
  NAMED_PERFORMANCE_WORKLOADS,
  runNamedPerformanceBenchmarks,
} from "../src/index.ts";
import {
  hashNamedPerformanceInputs,
  namedPerformanceArtifactHash,
} from "../src/performance-budgets-gate.ts";

function stepClock(): () => number {
  let now = 0;
  return (): number => {
    now += 1;
    return now;
  };
}

function dedicatedEvidence() {
  const routeHash = sha256Text("named-performance-test-route");
  const artifactHash = namedPerformanceArtifactHash();
  if (artifactHash === null) throw new Error("named performance test artifact is unavailable");
  const environmentId = "linux-x64-dedicated-test";
  const manifest = createDedicatedEnvironmentManifest(
    [
      {
        availability: "available",
        allocator: "test allocator",
        dedicatedHost: true,
        environment: {
          architecture: process.arch,
          artifactHash,
          clock: "dedicated monotonic test clock",
          compiler: "TypeScript native-free reference",
          cpu: "test cpu",
          environmentId,
          memoryBytes: 16_777_216,
          os: "linux test",
          powerPolicy: "test power policy",
          routeHash,
          runtime: `Node ${process.versions.node}`,
        },
        limitations: [],
        nextCommand: null,
        route: { routeHash, routeId: "dedicated-test", topology: "dedicated host" },
        timingGate: true,
        thermalPolicy: "test thermal policy",
        clockMetadata: {
          resolutionMicros: 1,
        },
      },
    ],
    {
      availability: "unavailable",
      correctness: "unavailable",
      limitations: ["not used by this test"],
      nextCommand: "node test",
      performance: "unavailable",
      platform: "windows-x64",
      source: "hermetic test capability probe",
    },
  );
  return {
    binding: { artifactHash, runtime: `Node ${process.versions.node}` },
    environmentId,
    manifest,
  };
}

describe("named TypeScript performance measurements", () => {
  it("changes the artifact binding when measured implementation input changes", () => {
    const baseline = hashNamedPerformanceInputs({
      "packages/sytui-core/src/render-pipeline.ts": "baseline",
      "packages/sytui-host-node/src/encoder.ts": "encoder",
      "packages/sytui-ui/src/index.ts": "ui",
    });
    const changed = hashNamedPerformanceInputs({
      "packages/sytui-core/src/render-pipeline.ts": "changed",
      "packages/sytui-host-node/src/encoder.ts": "encoder",
      "packages/sytui-ui/src/index.ts": "ui",
    });

    expect(changed).not.toBe(baseline);
  });

  it("covers the dedicated product matrix with bounded local diagnostics", async () => {
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      requiredWorkloads: DEDICATED_PERFORMANCE_WORKLOADS,
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: DEDICATED_PERFORMANCE_WORKLOADS,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      ...DEDICATED_PERFORMANCE_WORKLOADS,
    ]);
    expect(report.measurements.map((measurement) => measurement.idleFrames)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      0,
    ]);
    expect(report.measurements[4]?.metrics.frameCells).toBeTypeOf("number");
    expect(report.measurements[4]?.metrics.renderPasses).toBeTypeOf("number");
    expect(report.measurements[4]?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
  }, 30_000);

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
      expect(measurement.thresholdOutcome).toBe("not-measured");
      expect(measurement.cpuMicros).toBe(0);
      expect(measurement.rssBytes).toBe(0);
    }
  }, 30_000);

  it("requires queue and idle evidence only from workloads that measure it", async () => {
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      requiredWorkloads: ["idle", "parser-flood", "partial-writer"],
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["idle", "parser-flood", "partial-writer"],
    });
    const idle = report.measurements[0];
    const parser = report.measurements[1];
    const writer = report.measurements[2];

    expect(idle).toMatchObject({ idleFrames: 0, queuePeak: null });
    expect(idle?.metrics.operations).toBeGreaterThan(0);
    expect(idle?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(parser?.queuePeak).toBeTypeOf("number");
    expect(writer?.queuePeak).toBe(1);
    expect(writer?.metrics.queuePeak).toBe(writer?.queuePeak);
    expect(writer?.metrics.queuePeak).not.toBe(2);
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
      threshold: { p95Micros: 500 },
      thresholdOutcome: "over-threshold",
    });
    expect(measurement?.p95Micros).toBeGreaterThan(500);
  });

  it("blocks the threshold gate when dedicated evidence is absent", async () => {
    const report = await runNamedPerformanceBenchmarks({
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["idle"],
    });

    expect(report).toMatchObject({
      dedicatedHost: false,
      gate: {
        outcome: "blocked",
        reason: "dedicated timing-gated environment evidence is required",
      },
      thresholdsEnforced: false,
      timing: { status: "diagnostic" },
    });
    expect(() => assertNamedPerformanceGate(report)).toThrow("named performance gate blocked");
  });

  it("does not admit self-authored dedicated-host trust", async () => {
    const report = await runNamedPerformanceBenchmarks({
      dedicatedEvidence: dedicatedEvidence(),
      samples: MIN_TIMING_SAMPLES,
      thresholds: { idle: { rssBytes: 0 } },
      warmup: 0,
      workloads: ["idle"],
    });
    const measurement = report.measurements[0];

    expect(report).toMatchObject({
      dedicatedHost: false,
      evidence: { status: "untrusted" },
      gate: {
        failures: 1,
        outcome: "blocked",
        reason:
          "dedicated performance evidence admission is disabled until an independently authenticated control-plane trust root is provisioned",
      },
      thresholdsEnforced: false,
      timing: { status: "blocked", source: "performance.now" },
    });
    expect(measurement?.rssBytes).toBeGreaterThan(0);
    expect(measurement?.thresholdOutcome).toBe("over-threshold");
    expect(() => assertNamedPerformanceGate(report)).toThrow("named performance gate blocked");
  }, 30_000);

  it("fails closed when a required dedicated workload is omitted", async () => {
    await expect(
      runNamedPerformanceBenchmarks({
        dedicatedEvidence: dedicatedEvidence(),
        enforceThresholds: true,
        requiredWorkloads: DEDICATED_PERFORMANCE_WORKLOADS,
        samples: MIN_TIMING_SAMPLES,
        warmup: 0,
        workloads: ["no-op"],
      }),
    ).rejects.toThrow("required workload one-cell is not selected");
  }, 30_000);

  it("records repeatable CPU samples while keeping untrusted evidence blocked", async () => {
    const report = await runNamedPerformanceBenchmarks({
      dedicatedEvidence: dedicatedEvidence(),
      samples: MIN_TIMING_SAMPLES,
      thresholds: { idle: { cpuP95Micros: 0 } },
      warmup: 0,
      workloads: ["idle"],
    });
    const measurement = report.measurements[0];

    expect(measurement?.cpuSamplesMicros).toHaveLength(MIN_TIMING_SAMPLES);
    expect(measurement?.cpuP95Micros).toBeGreaterThanOrEqual(0);
    expect(measurement?.thresholdOutcome).toBe("over-threshold");
    expect(report.gate.outcome).toBe("blocked");
  }, 30_000);

  it("marks required queue and idle metrics as not measured", async () => {
    const report = await runNamedPerformanceBenchmarks({
      requiredMetrics: ["queuePeak", "idleFrames"],
      requiredWorkloads: ["idle"],
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["idle"],
    });
    const measurement = report.measurements[0];

    expect(measurement).toMatchObject({
      idleFrames: 0,
      queuePeak: null,
      thresholdOutcome: "not-measured",
    });
    expect(measurement?.metrics.operations).toBeGreaterThan(0);
    expect(report.gate.outcome).toBe("blocked");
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
      queuePeak: 1,
    });
    expect(writer?.queuePeak).toBe(writer?.metrics.queuePeak);
    expect(writer?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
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
