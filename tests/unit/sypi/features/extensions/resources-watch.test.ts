import { afterEach, expect, it, vi } from "vitest";
import { inMemoryExtensions } from "../../../../../apps/sypi/src/runtime/extensions.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { createExtensions } from "../../../../../apps/sypi/src/features/extensions/model.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("reads resources on the interval only until the page stops watching", async () => {
  vi.useFakeTimers();
  const reads = vi.fn<() => Promise<{ id: string; memoryBytes: number; cpuPermille: number }[]>>(
    async () => [{ id: "clock", memoryBytes: 1, cpuPermille: 2 }],
  );
  const config = testConfig();
  const extensions = createExtensions(
    { ...inMemoryExtensions({}), resources: reads },
    () => ({ ...config.extensions, resourcePollMs: 1000 }),
    () => config.extensionOps,
  );
  expect(extensions.state.get().resources).toBeUndefined();
  const stop = extensions.watchResources();
  await vi.advanceTimersByTimeAsync(0);
  expect(extensions.state.get().resources?.["clock"]?.memoryBytes).toBe(1);
  await vi.advanceTimersByTimeAsync(3000);
  expect(reads).toHaveBeenCalledTimes(4);
  stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});
