import { afterEach, expect, it, vi } from "vitest";
import { UsagePoller } from "../../../../packages/runtime/src/service/usage-poller.ts";

afterEach(() => vi.useRealTimers());

function source(fail: string[] = []) {
  const read: string[] = [];
  return {
    read,
    source: {
      ids: () => ["a", "b"],
      limits: async (id: string) => {
        read.push(id);
        if (fail.includes(id)) throw new Error("signed out");
      },
    },
  };
}

it("reads every account each interval, keeps going past a failing one, and stops when off or closed", async () => {
  vi.useFakeTimers();
  const { read, source: accounts } = source(["a"]);
  const poller = new UsagePoller(accounts);
  poller.setInterval(60);
  await vi.advanceTimersByTimeAsync(59_000);
  expect(read).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(read).toEqual(["a", "b"]);
  poller.setInterval(0);
  await vi.advanceTimersByTimeAsync(600_000);
  expect(read).toHaveLength(2);
  poller.setInterval(30);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(read).toHaveLength(4);
  poller.close();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(read).toHaveLength(4);
});
