import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { jsx, mount, Text } from "@sytui/jsx";
import {
  BenchmarkFailure,
  runTierABenchmarks,
  type BenchmarkAdapterResult,
  type BenchmarkCounters,
} from "@sytui/testing";

declare const process: {
  readonly argv: readonly string[];
  readonly stdout: Readonly<{ write(value: string): boolean }>;
  readonly stderr: Readonly<{ write(value: string): boolean }>;
  exitCode: number;
};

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
  const counters: BenchmarkCounters = {
    allocations: nodeCount + selection.snapshot.items.length,
    bytes: JSON.stringify(app.element).length,
    cellsScanned: app.element.children.length * 4,
    changedCells: app.element.children.length,
    nodesVisited: nodeCount,
    queuePeak: 0,
    writeCalls: 1,
  };
  const result: BenchmarkAdapterResult = {
    correctness: {
      activeIndex: selection.snapshot.activeIndex,
      childCount: app.element.children.length,
      requests: requests.map((request) => request.kind),
      virtualRange: [virtualization.snapshot.start, virtualization.snapshot.end],
    },
    counters,
  };
  app.dispose();
  selection.dispose();
  virtualization.dispose();
  return result;
}

const focused = process.argv.includes("--focused");
try {
  const report = runTierABenchmarks({
    adapterProbe,
    samples: focused ? 1 : 3,
    warmup: focused ? 0 : 1,
  });
  process.stdout.write(`${JSON.stringify(report)}\n`);
} catch (error: unknown) {
  const detail =
    error instanceof BenchmarkFailure
      ? `${error.code}: ${error.message}`
      : "unknown benchmark failure";
  process.stderr.write(`${detail}\n`);
  process.exitCode = 1;
}
