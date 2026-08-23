import { describe, expect, it } from "vitest";

import {
  RENDER_BUDGET_WORKLOADS,
  RenderBudgetFailure,
  runRenderBudgetDiagnostics,
  type RenderBudgetExecution,
  type RenderBudgetWorkload,
} from "../src/index.ts";

const environment = {
  architecture: "test-arch",
  artifactHash: "a".repeat(64),
  clock: "injected monotonic test clock",
  compiler: "test compiler",
  cpu: "test cpu",
  environmentId: "render-budget-test",
  memoryBytes: 1_000_000,
  os: "test os",
  powerPolicy: "test power policy",
  routeHash: "b".repeat(64),
  runtime: "test runtime",
};

function stepClock(): () => number {
  let now = 0;
  return (): number => {
    now += 1;
    return now;
  };
}

function deterministicRunner(
  workloadId: RenderBudgetWorkload,
  nowMicros: () => number,
): RenderBudgetExecution {
  nowMicros();
  return {
    correctness: { workloadId },
    phaseMicros: {
      admission: 1,
      composition: 2,
      interaction: 3,
      layout: 4,
      unicode: 5,
    },
    variant: "deterministic",
  };
}

describe("render budget diagnostics", () => {
  it("measures the complete workload inventory without enforcing timing", () => {
    const report = runRenderBudgetDiagnostics({
      environment,
      nowMicros: stepClock(),
      runner: deterministicRunner,
      samples: 2,
      warmup: 1,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      ...RENDER_BUDGET_WORKLOADS,
    ]);
    expect(report.budgetsEnforced).toBe(false);
    expect(report.timing).toEqual({ status: "diagnostic", source: "injected-monotonic-clock" });
    expect(
      report.measurements.every((measurement) => measurement.budgetOutcome === "not-configured"),
    ).toBe(true);
    expect(report.measurements.every((measurement) => measurement.samplesMicros.length === 2)).toBe(
      true,
    );
    expect(report.correctnessHash).toHaveLength(64);
  });

  it("reports an exceeded limit instead of turning it into a release gate", () => {
    const report = runRenderBudgetDiagnostics({
      budgets: { "no-op": { maxMicros: 0 } },
      environment,
      nowMicros: stepClock(),
      runner: deterministicRunner,
      samples: 1,
      warmup: 0,
      workloads: ["no-op"],
    });

    expect(report.budgetsEnforced).toBe(false);
    expect(report.measurements[0]).toMatchObject({
      budget: { maxMicros: 0 },
      budgetOutcome: "over-budget",
    });
  });

  it("reports deterministic render-shape metrics without making a timing claim", () => {
    const options = {
      environment,
      nowMicros: stepClock(),
      samples: 1,
      warmup: 0,
      workloads: ["no-op", "one-cell", "rows-1k", "rows-10k"] as const,
    };
    const report = runRenderBudgetDiagnostics(options);

    expect(report.timing).toEqual({ status: "diagnostic", source: "injected-monotonic-clock" });
    expect(report.budgetsEnforced).toBe(false);
    expect(report.measurements.map((measurement) => measurement.metrics)).toEqual([
      {
        frameCells: 80,
        maxMaterializedRows: 0,
        renderPasses: 1,
      },
      {
        frameCells: 1,
        maxMaterializedRows: 1,
        renderPasses: 1,
      },
      {
        frameCells: 4_800,
        maxMaterializedRows: 1_000,
        renderPasses: 1,
      },
      {
        frameCells: 36_800,
        maxMaterializedRows: 48,
        renderPasses: 9,
      },
    ]);
    expect(report.measurements.every((measurement) => measurement.metrics !== null)).toBe(true);
    expect(report.measurements.every((measurement) => Object.isFrozen(measurement.metrics))).toBe(
      true,
    );
  });

  it("rejects duplicate workloads and unsafe budget values", () => {
    expect(() =>
      runRenderBudgetDiagnostics({
        environment,
        runner: deterministicRunner,
        workloads: ["no-op", "no-op"],
      }),
    ).toThrow(RenderBudgetFailure);
    expect(() =>
      runRenderBudgetDiagnostics({
        budgets: { "one-cell": { p95Micros: -1 } },
        environment,
        runner: deterministicRunner,
        workloads: ["one-cell"],
      }),
    ).toThrow(RenderBudgetFailure);
  });

  it("fails closed when a diagnostic clock moves backwards", () => {
    const readings = [0, 3, 2];
    let index = 0;
    expect(() =>
      runRenderBudgetDiagnostics({
        environment,
        nowMicros: () => readings[index++],
        runner: deterministicRunner,
        samples: 1,
        warmup: 0,
        workloads: ["no-op"],
      }),
    ).toThrow("clock must return finite non-negative monotonic microseconds");
  });

  it("runs the built-in renderer workload path for rows, editor, and streams", () => {
    const report = runRenderBudgetDiagnostics({
      environment,
      samples: 1,
      warmup: 0,
      workloads: ["rows-1k", "rows-10k", "long-editor", "stream-append"],
    });

    expect(report.measurements).toHaveLength(4);
    expect(
      report.measurements.every((measurement) => measurement.correctnessHash.length === 64),
    ).toBe(true);
    expect(report.measurements.map((measurement) => measurement.variant)).toEqual([
      "1k-rows",
      "10k-rows-core-virtual-list",
      "long-editor-8k",
      "one-byte-and-high-rate-streaming-markdown",
    ]);

    const content = report.measurements[3];
    expect(content?.metrics).toMatchObject({
      idleCalls: 0,
      inputChunks: 377,
      logicalEntries: 10_000,
      acceptedInputBytes: 1_254_186,
      inputBytes: 1_992_042,
      markdownParsedCharacters: 262_516,
      markdownParsedChunks: 196,
      markdownRenderedRevisions: 8,
      markdownRevisionSamples: 2,
      markdownRevisions: 377,
      markdownSurfaceRevisions: 377,
      materializedEntries: 64,
      maxMaterializedRows: 64,
      queuePeak: 0,
      renderPasses: 12,
      transcriptControllerMaterializedEntries: 64,
      transcriptMaterializationCalls: 4,
      transcriptRenderedRevisions: 4,
      transcriptRevisions: 4,
    });
    expect(content?.correctnessHash).toHaveLength(64);

    const virtual = report.measurements[1];
    expect(virtual?.coverage).toEqual({
      frameworkVirtualization: "core-virtual-list",
      invalidationReasons: [
        "initial",
        "initial",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "resize",
        "data",
      ],
      lazySourceAccess: "materialized-range",
      logicalRows: 10_000,
      maxMaterializedRows: 48,
      maxSceneNodes: 49,
      overscanRows: 4,
      operations: [
        "materialize",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "resize",
        "update",
      ],
      rendererPath: "public-renderVirtualList",
      revisionSequence: ["1", "1", "2", "3", "4", "5", "6", "7", "8"],
      sampledOffsets: [0, 1, 2_500, 4_980, 7_500, 9_960],
      scenePath: "virtual-list-scene-layout-cellframe",
      sourceCalls: {
        initial: { getItem: 261, getKey: 261 },
        updated: { getItem: 28, getKey: 28 },
      },
      totalMaterializedRows: 377,
      viewportRows: 40,
      windowing: "framework-owned",
    });
    expect(report.measurements.filter((measurement) => measurement.coverage !== null)).toHaveLength(
      1,
    );
  }, 30_000);

  it("keeps the 10k virtual window bounded and repeatable", () => {
    const options = {
      environment,
      nowMicros: (() => {
        let now = 0;
        return (): number => {
          now += 100;
          return now;
        };
      })(),
      workloads: ["rows-10k"] as const,
      samples: 2,
      warmup: 0,
    };
    const first = runRenderBudgetDiagnostics(options);
    const second = runRenderBudgetDiagnostics(options);
    const measurement = first.measurements[0];

    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(measurement?.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(measurement?.variant).toBe("10k-rows-core-virtual-list");
    expect(measurement?.coverage).toMatchObject({
      frameworkVirtualization: "core-virtual-list",
      lazySourceAccess: "materialized-range",
      maxMaterializedRows: 48,
      maxSceneNodes: 49,
      operations: [
        "materialize",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "scroll",
        "resize",
        "update",
      ],
      rendererPath: "public-renderVirtualList",
      scenePath: "virtual-list-scene-layout-cellframe",
      sourceCalls: {
        initial: { getItem: 261, getKey: 261 },
        updated: { getItem: 28, getKey: 28 },
      },
      windowing: "framework-owned",
    });
    expect(measurement?.p95Micros).toBeGreaterThanOrEqual(measurement?.p50Micros);
    expect(measurement?.p95Micros).toBeLessThan(500_000);
    expect(first.budgetsEnforced).toBe(false);
    expect(first.timing.status).toBe("diagnostic");
  }, 30_000);
});
