import { afterEach, expect, it, vi } from "vitest";
import {
  inMemoryExtensions,
  type ExtensionDetails,
  type ExtensionResources,
  type ExtensionsSource,
} from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { mountFeature } from "../testing.tsx";
import {
  EXTENSIONS_OPEN,
  extensionsFeature,
} from "../../../../../apps/sypi/src/features/extensions/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const detail = (id: string, name: string): ExtensionDetails => ({
  id,
  name,
  version: "1.0.0",
  description: `${name} extension`,
  permissions: { mode: "required", capabilities: [] },
  program: "node dist/main.js",
  files: [],
  commands: [],
  tools: [],
  surfaces: { statusSegments: [], actions: [] },
});

it("shows memory (JS for a thread) and CPU of a running extension, flags a heavy one, and says a stopped one is not running", async () => {
  const reads = vi.fn<() => Promise<readonly ExtensionResources[]>>(async () => [
    { id: "clock", memoryBytes: 48 * 1_048_576, memoryScope: "js", cpuPermille: 30 },
    { id: "miner", memoryBytes: 1536 * 1_048_576, cpuPermille: 20 },
  ]);
  const source: ExtensionsSource = {
    ...inMemoryExtensions(
      {},
      [],
      [],
      [detail("clock", "Clock"), detail("miner", "Miner"), detail("idle", "Idle")],
    ),
    resources: reads,
  };
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    columns: 150,
    rows: 44,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const frame = m.view.frame();
  // A thread plugin's figure is its JS heap, so it is labelled as such; a process plugin's is not.
  expect(frame).toContain("Memory (JS) 48 MB");
  expect(frame).toContain("CPU 3%");
  expect(frame).toContain("Memory 1.5 GB");
  expect(frame).toContain("not running");
  // Only the 1.5 GB one is over the 256 MB default limit; the 48 MB one is not flagged.
  expect(frame.match(/Heavy/gu)).toHaveLength(1);
});

it("lists each keep-alive hold of a running extension by its reason, and none on one without holds", async () => {
  const source: ExtensionsSource = {
    ...inMemoryExtensions({}, [], [], [detail("relay", "Relay"), detail("clock", "Clock")]),
    resources: async () => [
      { id: "relay", memoryBytes: 8 * 1_048_576, holds: ["relay listening", "upload in flight"] },
      { id: "clock", memoryBytes: 8 * 1_048_576 },
    ],
  };
  const m = await mountFeature(extensionsFeature({ source }), ["palette"], {
    columns: 150,
    rows: 44,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(EXTENSIONS_OPEN);
  await m.settle();
  const frame = m.view.frame();
  expect(frame).toContain("Kept awake: relay listening");
  expect(frame).toContain("Kept awake: upload in flight");
  expect(frame.match(/Kept awake/gu)).toHaveLength(2);
});
