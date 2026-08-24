import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { sha256Text } from "@sytui/spec";
import {
  assertNamedPerformanceGate,
  createDedicatedEnvironmentManifest,
  DEDICATED_PERFORMANCE_WORKLOADS,
  MIN_TIMING_SAMPLES,
  NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
  NAMED_PERFORMANCE_WORKLOADS,
  runNamedPerformanceBenchmarks,
} from "../src/index.ts";
import {
  countIdleFramesFromSchedulerSnapshots,
  peakQueueFromWriterSnapshots,
  type NamedPerformanceExecution,
  type NamedPerformanceRunner,
  type NamedPerformanceSchedulerSnapshot,
  type NamedPerformanceWriterSnapshot,
} from "../src/performance-budgets.ts";
import {
  hashNamedPerformanceInputs,
  MAX_NAMED_PERFORMANCE_METRIC,
  namedPerformanceArtifactSourcePaths,
  namedPerformanceArtifactHash,
  observeNamedPerformanceMetricSample,
  type NamedPerformanceResourceSnapshot,
  resolveNamedPerformanceRequiredMetrics,
} from "../src/performance-budgets-gate.ts";
import { runIdle } from "../src/performance-budgets-workloads.ts";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const NAMED_PERFORMANCE_SOURCE_ROOTS = [
  "packages/sytui-core/src",
  "packages/sytui-controllers/src",
  "packages/sytui-host-node/src",
  "packages/sytui-jsx/src",
  "packages/sytui-spec/src",
  "packages/sytui-ui/src",
  "packages/sytui/src",
  "packages/sytui-testing/src",
] as const;
const NAMED_PERFORMANCE_ARTIFACT_INPUTS = [
  "package.json",
  "package-lock.json",
  "tsconfig.base.json",
  "tsconfig.sytui.json",
  "scripts/sytui/build-packages.mjs",
  "packages/sytui-testing/package.json",
  "packages/sytui-testing/tsconfig.build.json",
  "packages/sytui/package.json",
  "packages/sytui/tsconfig.build.json",
  "packages/sytui-spec/package.json",
  "packages/sytui-spec/tsconfig.build.json",
  "packages/sytui-core/package.json",
  "packages/sytui-core/tsconfig.build.json",
  "packages/sytui-controllers/package.json",
  "packages/sytui-controllers/tsconfig.build.json",
  "packages/sytui-host-node/package.json",
  "packages/sytui-host-node/tsconfig.build.json",
  "packages/sytui-jsx/package.json",
  "packages/sytui-jsx/tsconfig.build.json",
  "packages/sytui-ui/package.json",
  "packages/sytui-ui/tsconfig.build.json",
  "scripts/sytui/p4-04-performance.mjs",
  "scripts/sytui/p4-04-performance-paths.mjs",
  "scripts/sytui/p4-04-performance-receipt.mjs",
  "scripts/sytui/p4-04-artifacts.mjs",
  "scripts/sytui/p4-04-performance.test.mjs",
  "scripts/sytui/p4-04-artifacts.test.mjs",
  "scripts/sytui/check-quality-p4-04-budgets.mjs",
  "scripts/sytui/release-evidence-admission.mjs",
  "scripts/sytui/release-evidence-gate-support.mjs",
  "scripts/sytui/release-evidence-gate.mjs",
] as const;

function copyNamedPerformanceFixture(destination: string): void {
  for (const relativePath of NAMED_PERFORMANCE_ARTIFACT_INPUTS) {
    const target = join(destination, relativePath);
    mkdirp(dirname(target));
    copyFileSync(join(REPOSITORY_ROOT, relativePath), target);
  }
  for (const relativePath of NAMED_PERFORMANCE_SOURCE_ROOTS) {
    cpSync(join(REPOSITORY_ROOT, relativePath), join(destination, relativePath), {
      recursive: true,
    });
  }
}

function mkdirp(path: string): void {
  mkdirSync(path, { recursive: true });
}

function requireArtifactPaths(paths: readonly string[] | null): readonly string[] {
  if (paths === null) throw new Error("named performance artifact closure is unavailable");
  return paths;
}

function stepClock(): () => number {
  let now = 0;
  return (): number => {
    now += 1;
    return now;
  };
}

function injectedSnapshotRunner(
  schedulerSnapshots: readonly NamedPerformanceSchedulerSnapshot[],
  writerSnapshots: readonly NamedPerformanceWriterSnapshot[],
): NamedPerformanceRunner {
  return (workloadId): NamedPerformanceExecution => {
    if (workloadId === "idle") {
      const idleFrames = countIdleFramesFromSchedulerSnapshots(schedulerSnapshots);
      return {
        correctness: {
          idleFrames,
          schedulerBuilds: schedulerSnapshots.map((snapshot) => snapshot.lastCompletedBuildId),
        },
        metrics: { bytes: 0, idleFrames, operations: schedulerSnapshots.length },
        variant: "injected-scheduler-snapshots",
      };
    }
    if (workloadId === "partial-writer") {
      const queuePeak = peakQueueFromWriterSnapshots(writerSnapshots);
      return {
        correctness: {
          queuePeak,
          writerQueues: writerSnapshots.map((snapshot) => snapshot.queuedTransactions),
        },
        metrics: { bytes: 0, operations: writerSnapshots.length, queuePeak },
        variant: "injected-writer-snapshots",
      };
    }
    throw new Error(`unexpected injected workload ${workloadId}`);
  };
}

function sequenceRunner(
  workloadId: "idle" | "partial-writer",
  executions: readonly NamedPerformanceExecution[],
): NamedPerformanceRunner {
  let index = 0;
  return (requestedWorkload): NamedPerformanceExecution => {
    if (requestedWorkload !== workloadId) {
      throw new Error(`unexpected sequence workload ${requestedWorkload}`);
    }
    const execution = executions[index];
    index += 1;
    if (execution === undefined) throw new Error("sequence runner was sampled too many times");
    return execution;
  };
}

function sequenceResourceSampler(
  snapshots: readonly NamedPerformanceResourceSnapshot[],
): (workloadId: string) => NamedPerformanceResourceSnapshot {
  let index = 0;
  return (): NamedPerformanceResourceSnapshot => {
    const snapshot = snapshots[index];
    index += 1;
    if (snapshot === undefined) throw new Error("resource sampler was sampled too many times");
    return snapshot;
  };
}

function invalidIdleMetricRunner(): NamedPerformanceExecution {
  return {
    correctness: { workloadId: "idle" },
    metrics: {
      bytes: 0,
      idleFrames: MAX_NAMED_PERFORMANCE_METRIC + 1,
      operations: 1,
    },
    variant: "invalid-counter",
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
  it("measures idle work only after a completed baseline frame", () => {
    const execution = runIdle(stepClock());

    expect(execution).toMatchObject({
      correctness: { baselineFrame: true, idleFrames: 0, invalidation: false },
      metrics: { idleFrames: 0, operations: 8 },
      variant: "retained-scheduler-idle-window",
    });
  });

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

  it("binds and detects mutations across the measured implementation closure", () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-performance-artifact-"));
    const mutationTargets = [
      "packages/sytui-core/src/render-pipeline.ts",
      "packages/sytui-controllers/src/selection.ts",
      "packages/sytui-host-node/src/encoder.ts",
      "packages/sytui-jsx/src/render.ts",
      "packages/sytui-spec/src/canonical.ts",
      "packages/sytui-ui/src/components.ts",
      "packages/sytui/src/index.ts",
      "packages/sytui-testing/src/performance-budgets.ts",
      "package.json",
      "package-lock.json",
      "tsconfig.base.json",
      "tsconfig.sytui.json",
      "scripts/sytui/build-packages.mjs",
      "scripts/sytui/p4-04-performance.mjs",
      "scripts/sytui/p4-04-performance-paths.mjs",
      "scripts/sytui/p4-04-performance-receipt.mjs",
      "packages/sytui-core/tsconfig.build.json",
      "packages/sytui-ui/package.json",
    ] as const;

    try {
      copyNamedPerformanceFixture(fixture);
      const baseline = namedPerformanceArtifactHash(fixture);
      expect(baseline).toMatch(/^[a-f0-9]{64}$/u);

      for (const relativePath of mutationTargets) {
        const path = join(fixture, relativePath);
        const original = readFileSync(path, "utf8");
        writeFileSync(path, `${original}\n// mutation-sensitive artifact test\n`);
        expect(namedPerformanceArtifactHash(fixture), relativePath).not.toBe(baseline);
        writeFileSync(path, original);
      }

      const missingClosureInput = join(fixture, "scripts/sytui/p4-04-performance-receipt.mjs");
      rmSync(missingClosureInput);
      expect(namedPerformanceArtifactHash(fixture)).toBeNull();

      const symlinkedClosureInput = join(fixture, "scripts/sytui/p4-04-performance.mjs");
      rmSync(symlinkedClosureInput);
      symlinkSync(
        join(REPOSITORY_ROOT, "scripts/sytui/p4-04-performance.mjs"),
        symlinkedClosureInput,
      );
      expect(namedPerformanceArtifactHash(fixture)).toBeNull();
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  });

  it("exposes a complete, duplicate-free artifact closure", () => {
    const sourcePaths = requireArtifactPaths(namedPerformanceArtifactSourcePaths());

    expect(new Set(sourcePaths)).toHaveLength(sourcePaths.length);
    expect(sourcePaths).toContain("scripts/sytui/release-evidence-gate-support.mjs");
    expect(sourcePaths).toContain("scripts/sytui/p4-04-artifacts.mjs");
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
    expect(DEDICATED_PERFORMANCE_WORKLOADS).toEqual(NAMED_PERFORMANCE_WORKLOADS);
    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      ...NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
    ]);
    expect(
      report.measurements.find((measurement) => measurement.workloadId === "idle"),
    ).toMatchObject({ idleFrames: 0 });
    const nonIdle = report.measurements.filter((measurement) => measurement.workloadId !== "idle");
    expect(nonIdle.map((measurement) => measurement.idleFrames)).toEqual(nonIdle.map(() => null));
    expect(report.measurements[4]?.metrics.frameCells).toBeTypeOf("number");
    expect(report.measurements[4]?.metrics.renderPasses).toBeTypeOf("number");
    expect(report.measurements[5]).toMatchObject({
      metrics: { acceptedBytes: 1_254_186, bytes: 1_992_042 },
      variant: "one-byte-and-high-rate-streaming-markdown",
    });
    expect(report.measurements[7]?.metrics.editorCommands).toBe(7);
    expect(report.measurements[8]?.metrics.frameCells).toBeTypeOf("number");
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
      expect(measurement.cpuP95Micros).toBeNull();
      expect(measurement.cpuMicros).toBeNull();
      expect(measurement.rssBytes).toBeNull();
    }
  }, 30_000);

  it("keeps a passing diagnostic threshold non-authoritative", async () => {
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      requiredWorkloads: ["parser-flood"],
      sampleResources: true,
      samples: 1,
      warmup: 0,
      workloads: ["parser-flood"],
    });

    expect(report.measurements[0]?.thresholdOutcome).toBe("within-threshold");
    expect(report).toMatchObject({
      gate: { outcome: "blocked" },
      thresholdsEnforced: false,
      timing: { status: "diagnostic" },
    });
  });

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

    expect(idle).toMatchObject({
      idleFrames: 0,
      queuePeak: null,
      variant: "retained-scheduler-idle-window",
    });
    expect(idle?.metrics.bytes).toBeGreaterThan(0);
    expect(idle?.metrics.operations).toBeGreaterThan(0);
    expect(idle?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(parser?.queuePeak).toBeTypeOf("number");
    expect(writer?.queuePeak).toBe(1);
    expect(writer?.metrics.queuePeak).toBe(writer?.queuePeak);
    expect(writer?.metrics.queuePeak).not.toBe(2);
  }, 30_000);

  it("derives idle correctness from a committed frame and unchanged epoch", () => {
    const execution = runIdle(stepClock());

    expect(execution.correctness).toMatchObject({
      buildId: "1",
      finalBuildId: "1",
      idleFrames: 0,
      invalidation: false,
      invalidationEpoch: "1",
    });
    expect(execution.metrics).toMatchObject({
      idleFrames: 0,
      operations: 8,
    });
    expect(execution.metrics.bytes).toBeGreaterThan(0);
  });

  it("counts stray idle work from scheduler build snapshots", async () => {
    const schedulerSnapshots = [
      { lastCompletedBuildId: "build-0" },
      { lastCompletedBuildId: "build-1" },
      { lastCompletedBuildId: "build-1" },
      { lastCompletedBuildId: "build-2" },
    ] as const;
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      runner: injectedSnapshotRunner(schedulerSnapshots, []),
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["idle"],
      thresholds: { idle: { idleFrames: 0 } },
    });
    const measurement = report.measurements[0];

    expect(measurement).toMatchObject({
      idleFrames: 2,
      metrics: { idleFrames: 2 },
    });
    expect(report.gate).toMatchObject({
      outcome: "blocked",
      reason: "injected workload runners cannot produce dedicated timing evidence",
    });
  });

  it("tracks writer queue growth instead of a fixed queue peak", async () => {
    const baseline = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      runner: injectedSnapshotRunner([], [{ queuedTransactions: 0 }, { queuedTransactions: 1 }]),
      sampleResources: false,
      samples: 1,
      warmup: 0,
      workloads: ["partial-writer"],
    });
    const mutated = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      runner: injectedSnapshotRunner(
        [],
        [
          { queuedTransactions: 0 },
          { queuedTransactions: 1 },
          { queuedTransactions: 3 },
          { queuedTransactions: 0 },
        ],
      ),
      sampleResources: false,
      samples: 1,
      warmup: 0,
      thresholds: { "partial-writer": { queuePeak: 2 } },
      workloads: ["partial-writer"],
    });

    expect(baseline.measurements[0]?.metrics.queuePeak).toBe(1);
    expect(mutated.measurements[0]).toMatchObject({
      metrics: { queuePeak: 3 },
      queuePeak: 3,
    });
    expect(mutated.gate.outcome).toBe("blocked");
  });

  it("keeps the observed scheduler peak when idle work varies between samples", async () => {
    const report = await runNamedPerformanceBenchmarks({
      requiredMetrics: ["idleFrames"],
      requiredWorkloads: ["idle"],
      runner: sequenceRunner("idle", [
        {
          correctness: { stable: true },
          metrics: { bytes: 0, idleFrames: 0, operations: 1 },
          variant: "injected-idle-samples",
        },
        {
          correctness: { stable: true },
          metrics: { bytes: 0, idleFrames: 3, operations: 1 },
          variant: "injected-idle-samples",
        },
        {
          correctness: { stable: true },
          metrics: { bytes: 0, idleFrames: 1, operations: 1 },
          variant: "injected-idle-samples",
        },
      ]),
      sampleResources: false,
      samples: 3,
      warmup: 0,
      workloads: ["idle"],
    });
    const measurement = report.measurements[0];

    expect(measurement).toMatchObject({
      idleFrames: 3,
      metrics: { idleFrames: 3 },
    });
  });

  it("does not manufacture a required metric when one sample omits its observation", async () => {
    const report = await runNamedPerformanceBenchmarks({
      requiredMetrics: ["queuePeak"],
      requiredWorkloads: ["partial-writer"],
      runner: sequenceRunner("partial-writer", [
        {
          correctness: { stable: true },
          metrics: { bytes: 0, operations: 1, queuePeak: 1 },
          variant: "injected-writer-samples",
        },
        {
          correctness: { stable: true },
          metrics: { bytes: 0, operations: 1 },
          variant: "injected-writer-samples",
        },
        {
          correctness: { stable: true },
          metrics: { bytes: 0, operations: 1, queuePeak: 2 },
          variant: "injected-writer-samples",
        },
      ]),
      sampleResources: false,
      samples: 3,
      warmup: 0,
      workloads: ["partial-writer"],
    });
    const measurement = report.measurements[0];

    expect(measurement).toMatchObject({
      queuePeak: null,
      thresholdOutcome: "not-measured",
    });
    expect(measurement?.metrics.queuePeak).toBeUndefined();
  });

  it("rejects empty injected observations instead of manufacturing required metrics", () => {
    expect(() => countIdleFramesFromSchedulerSnapshots([])).toThrow(
      "scheduler snapshots need 2 through",
    );
    expect(() => peakQueueFromWriterSnapshots([])).toThrow("writer snapshots need 2 through");
  });

  it("requires a scheduler baseline before reporting an idle-frame count", () => {
    expect(() =>
      countIdleFramesFromSchedulerSnapshots([{ lastCompletedBuildId: "build-1" }]),
    ).toThrow("scheduler snapshots need 2 through");
    expect(() =>
      countIdleFramesFromSchedulerSnapshots([
        { lastCompletedBuildId: "" },
        { lastCompletedBuildId: "build-1" },
      ]),
    ).toThrow("scheduler snapshot has an invalid build id");
    expect(() =>
      countIdleFramesFromSchedulerSnapshots([
        { lastCompletedBuildId: null },
        { lastCompletedBuildId: "build-1" },
      ]),
    ).toThrow("scheduler snapshot must include a completed baseline");
    expect(() => peakQueueFromWriterSnapshots([{ queuedTransactions: 0 }])).toThrow(
      "writer snapshots need 2 through",
    );
    expect(() =>
      countIdleFramesFromSchedulerSnapshots([
        { lastCompletedBuildId: "build-1" },
        { lastCompletedBuildId: null },
      ]),
    ).toThrow("scheduler snapshot lost its completed baseline");
  });

  it("rejects a summary counter that disagrees with raw workload observations", async () => {
    await expect(
      runNamedPerformanceBenchmarks({
        nowMicros: stepClock(),
        runner: () => ({
          correctness: { stable: true },
          metrics: { bytes: 0, idleFrames: 0, operations: 1 },
          metricEvidence: {
            idleSchedulerSnapshots: [
              { lastCompletedBuildId: "build-1" },
              { lastCompletedBuildId: "build-2" },
            ],
          },
          variant: "mismatched-evidence",
        }),
        sampleResources: false,
        samples: 1,
        warmup: 0,
        workloads: ["idle"],
      }),
    ).rejects.toThrow("idleFrames that differ from snapshots");
  });

  it("clears a metric after an injected sample omits its observation", () => {
    const observed = observeNamedPerformanceMetricSample(
      {
        idleFrames: undefined,
        idleFramesObserved: true,
        queuePeak: undefined,
        queuePeakObserved: true,
      },
      { bytes: 0, idleFrames: 3, operations: 1, queuePeak: 2 },
    );
    const missing = observeNamedPerformanceMetricSample(observed, {
      bytes: 0,
      operations: 1,
    });

    expect(observed).toEqual({
      idleFrames: 3,
      idleFramesObserved: true,
      queuePeak: 2,
      queuePeakObserved: true,
    });
    expect(missing).toEqual({
      idleFrames: undefined,
      idleFramesObserved: false,
      queuePeak: undefined,
      queuePeakObserved: false,
    });
    expect(() =>
      observeNamedPerformanceMetricSample(observed, {
        bytes: 0,
        idleFrames: MAX_NAMED_PERFORMANCE_METRIC + 1,
        operations: 1,
      }),
    ).toThrow("metric observation is invalid");
  });

  it("keeps release-required queue and idle metrics when overrides try to clear them", () => {
    const required = resolveNamedPerformanceRequiredMetrics({
      enforceThresholds: true,
      requiredMetricsByWorkload: { idle: [], "partial-writer": [] },
      requiredWorkloads: ["idle", "partial-writer"],
    });

    expect(required).toEqual({
      idle: ["idleFrames"],
      "partial-writer": ["queuePeak"],
    });
  });

  it("rejects unbounded required counters instead of accepting fabricated peaks", async () => {
    await expect(
      runNamedPerformanceBenchmarks({
        requiredWorkloads: ["idle"],
        runner: invalidIdleMetricRunner,
        sampleResources: false,
        samples: 1,
        warmup: 0,
        workloads: ["idle"],
      }),
    ).rejects.toThrow("runner returned an invalid idleFrames");
  });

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

  it("requires the canonical release workload matrix for enforced evidence", async () => {
    await expect(
      runNamedPerformanceBenchmarks({
        dedicatedEvidence: dedicatedEvidence(),
        enforceThresholds: true,
        samples: 1,
        warmup: 0,
        workloads: ["idle"],
      }),
    ).rejects.toThrow("required workload no-op is not selected");
  });

  it("does not admit self-authored dedicated-host trust", async () => {
    const report = await runNamedPerformanceBenchmarks({
      dedicatedEvidence: dedicatedEvidence(),
      enforceThresholds: false,
      requiredWorkloads: ["idle"],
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
    expect(["within-threshold", "over-threshold"]).toContain(measurement?.thresholdOutcome);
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

  it("uses injected resource observations without claiming process evidence", async () => {
    const report = await runNamedPerformanceBenchmarks({
      nowMicros: stepClock(),
      resourceSampler: sequenceResourceSampler([
        { cpuMicros: 100, rssBytes: 1_000 },
        { cpuMicros: 105, rssBytes: 1_100 },
        { cpuMicros: 105, rssBytes: 1_100 },
        { cpuMicros: 112, rssBytes: 1_300 },
      ]),
      samples: 2,
      warmup: 0,
      workloads: ["idle"],
    });
    const measurement = report.measurements[0];

    expect(report.timing).toMatchObject({
      resources: "injected",
      source: "injected-monotonic-clock",
      status: "diagnostic",
    });
    expect(measurement).toMatchObject({
      cpuMicros: 12,
      cpuP95Micros: 7,
      cpuSamplesMicros: [5, 7],
      rssBytes: 1_300,
    });
    expect(report.gate.outcome).toBe("blocked");
  });

  it("rejects invalid or incomplete injected resource observations", async () => {
    await expect(
      runNamedPerformanceBenchmarks({
        resourceSampler: () => ({ cpuMicros: 1, rssBytes: 0 }),
        samples: 1,
        warmup: 0,
        workloads: ["idle"],
      }),
    ).rejects.toThrow("idle returned an invalid resource sample");
    await expect(
      runNamedPerformanceBenchmarks({
        resourceSampler: sequenceResourceSampler([
          { cpuMicros: 10, rssBytes: 1_000 },
          { cpuMicros: 9, rssBytes: 1_000 },
        ]),
        samples: 1,
        warmup: 0,
        workloads: ["idle"],
      }),
    ).rejects.toThrow("idle returned an invalid CPU sample");
    await expect(
      runNamedPerformanceBenchmarks({
        resourceSampler: () => ({ cpuMicros: 1, rssBytes: 1 }),
        sampleResources: false,
        samples: 1,
        warmup: 0,
        workloads: ["idle"],
      }),
    ).rejects.toThrow("resource sampler requires resource sampling");
  });

  it("rejects an invalid process RSS sample instead of reporting a zero budget", async () => {
    const memoryUsage = vi.spyOn(process, "memoryUsage").mockReturnValue({
      arrayBuffers: 0,
      external: 0,
      heapTotal: 0,
      heapUsed: 0,
      rss: Number.NaN,
    });
    try {
      await expect(
        runNamedPerformanceBenchmarks({
          sampleResources: true,
          samples: 1,
          warmup: 0,
          workloads: ["idle"],
        }),
      ).rejects.toThrow("idle returned an invalid RSS sample");
    } finally {
      memoryUsage.mockRestore();
    }
  });

  it("rejects a zero RSS sample instead of treating it as observed memory", async () => {
    const memoryUsage = vi.spyOn(process, "memoryUsage").mockReturnValue({
      arrayBuffers: 0,
      external: 0,
      heapTotal: 0,
      heapUsed: 0,
      rss: 0,
    });
    try {
      await expect(
        runNamedPerformanceBenchmarks({
          sampleResources: true,
          samples: 1,
          warmup: 0,
          workloads: ["idle"],
        }),
      ).rejects.toThrow("idle returned an invalid RSS sample");
    } finally {
      memoryUsage.mockRestore();
    }
  });
});
