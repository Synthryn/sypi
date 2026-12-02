import { afterEach, expect, it, vi } from "vitest";
import { FRAME_MS, onFrame } from "../../../../apps/sypi/src/state/frame.ts";

afterEach(() => vi.useRealTimers());

it("runs every job queued within one frame together, at most 60 frames a second", () => {
  vi.useFakeTimers();
  const start = Date.now();
  const log: string[] = [];
  onFrame(() => log.push(`a@${Date.now() - start}`));
  vi.advanceTimersByTime(5);
  onFrame(() => log.push(`b@${Date.now() - start}`));
  vi.advanceTimersByTime(FRAME_MS * 3);
  expect(log).toEqual([`a@${FRAME_MS}`, `b@${FRAME_MS}`]);
  expect(1000 / FRAME_MS).toBeLessThanOrEqual(60);
});

it("holds no timer while nothing waits, and cancelling the last job releases it", () => {
  vi.useFakeTimers();
  expect(vi.getTimerCount()).toBe(0);
  const cancel = onFrame(() => undefined);
  expect(vi.getTimerCount()).toBe(1);
  cancel();
  expect(vi.getTimerCount()).toBe(0);
  const job = vi.fn<() => void>();
  onFrame(job);
  vi.advanceTimersByTime(FRAME_MS);
  expect(job).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
