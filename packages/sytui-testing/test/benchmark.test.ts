import { describe, expect, it } from "vitest";

import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { jsx, mount, Text } from "@sytui/jsx";
import {
  TIER_A_WORKLOADS,
  runTierABenchmarks,
  validateBenchmarkRecord,
  type BenchmarkAdapterResult,
  type BenchmarkCounters,
} from "../src/index.ts";

function emptyCounters(): BenchmarkCounters {
  return {
    allocations: 0,
    bytes: 0,
    cellsScanned: 0,
    changedCells: 0,
    nodesVisited: 0,
    queuePeak: 0,
    writeCalls: 0,
  };
}

function adapterProbe(nodeCount: number): BenchmarkAdapterResult {
  let state = { nodeCount };
  const listeners: Array<() => void> = [];
  const source = {
    dispose: (): void => {
      listeners.length = 0;
    },
    getSnapshot: (): Readonly<{ readonly nodeCount: number }> => state,
    render: (current: Readonly<{ readonly nodeCount: number }>) =>
      jsx("view", {
        children: Array.from({ length: current.nodeCount }, (_, index) =>
          Text({ text: `item-${index}`, selectable: index === 0 }),
        ),
        label: "benchmark adapter",
      }),
    subscribe: (listener: () => void): (() => void) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  };
  const app = mount(source, { maxRequests: 32 });
  const handle = app.handle("item-0");
  handle.focus();
  handle.measure();
  handle.command("item.activate");
  state = { nodeCount: nodeCount + 1 };
  for (const listener of listeners) listener();
  const selection = new SelectionController({
    items: Array.from({ length: Math.min(32, nodeCount) }, (_, index) => ({
      id: `item-${index}`,
      label: `item ${index}`,
    })),
  });
  selection.dispatch({ kind: "keyboard", key: "ArrowDown" });
  const virtualization = new VirtualizationController({
    itemCount: nodeCount,
    overscan: 4,
    viewportSize: 40,
  });
  virtualization.scrollTo(Math.floor(nodeCount / 2));
  const requests = app.drainRequests();
  const result = {
    correctness: {
      activeIndex: selection.snapshot.activeIndex,
      childCount: app.element.children.length,
      requests: requests.map((request) => request.kind),
      virtualRange: [virtualization.snapshot.start, virtualization.snapshot.end],
    },
    counters: {
      ...emptyCounters(),
      allocations: nodeCount + selection.snapshot.items.length,
      bytes: JSON.stringify(app.element).length,
      cellsScanned: app.element.children.length * 4,
      changedCells: app.element.children.length,
      nodesVisited: nodeCount,
      writeCalls: 1,
    },
  };
  app.dispose();
  selection.dispose();
  virtualization.dispose();
  return result;
}

describe("SyTUI Tier A headless benchmarks", () => {
  it("emits every Tier A workload with schema-valid records and no wall-time claim", () => {
    const report = runTierABenchmarks({
      adapterProbe,
      samples: 1,
      warmup: 0,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      ...TIER_A_WORKLOADS,
    ]);
    expect(report.dedicatedHost).toBe(false);
    expect(report.wallTimeBudgetsEnforced).toBe(false);
    expect(report.measurements).toHaveLength(8);
    for (const measurement of report.measurements) {
      const validated = validateBenchmarkRecord(measurement.result);
      expect(validated.ok).toBe(true);
      expect(measurement.result.status).toBe("available");
      expect(measurement.result.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(measurement.counters.nodesVisited).toBeGreaterThan(0);
      expect(Object.values(measurement.phases).every((value) => value >= 0)).toBe(true);
    }
  }, 120_000);

  it("repeats the same correctness hashes for a fixed adapter probe", () => {
    const options = { adapterProbe, workloads: ["W09"] as const, samples: 1, warmup: 0 };
    const first = runTierABenchmarks(options);
    const second = runTierABenchmarks(options);

    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(first.measurements.map((measurement) => measurement.result.correctnessHash)).toEqual(
      second.measurements.map((measurement) => measurement.result.correctnessHash),
    );
  });

  it("rejects a Tier A run without the W09 adapter proof", () => {
    expect(() => runTierABenchmarks({ workloads: ["W09"], samples: 1, warmup: 0 })).toThrow(
      "native JSX adapter probe",
    );
  });
});
