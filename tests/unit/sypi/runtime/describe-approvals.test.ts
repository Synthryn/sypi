import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvalDescriber,
  type ApprovalDescriber,
} from "../../../../apps/sypi/src/runtime/describe-approvals.ts";

const BACKOFF = { firstMs: 100, maxMs: 400 };
const waiting = (...ids: string[]) => ids.map((approvalId) => ({ approvalId }));

let live: ApprovalDescriber | undefined;
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  live?.stop();
  vi.useRealTimers();
});

/** A runtime whose reads fail or miss the approval `misses` times, then describe it; each read feeds the describer as connect does. */
function runtime(misses: number, failing: boolean) {
  const reads = { count: 0, waiting: ["a1"] as string[] };
  const describer: ApprovalDescriber = approvalDescriber(async () => {
    reads.count++;
    if (reads.count <= misses && failing) throw new Error("read failed");
    const described = reads.count > misses;
    describer.see(waiting(...reads.waiting), () => described);
  }, BACKOFF);
  live = describer;
  return { reads, describer };
}

describe("approvals waiting without details", () => {
  it("keeps reading through failed reads until one describes the approval, then stops", async () => {
    const { reads, describer } = runtime(3, true);
    describer.see(waiting("a1"), () => false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads.count).toBe(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads.count).toBe(4);
  });

  it("keeps reading when a read raced ahead of the listing and came back undescribed", async () => {
    const { reads, describer } = runtime(3, false);
    describer.see(waiting("a1"), () => false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads.count).toBe(4);
    expect(describer.asked.has("a1")).toBe(true);
  });

  it("waits longer between reads, up to the cap", async () => {
    const { reads, describer } = runtime(Number.POSITIVE_INFINITY, false);
    describer.see(waiting("a1"), () => false);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.count).toBe(1);
    // First retry after 100 ms, then 200, then 400 and 400 again.
    await vi.advanceTimersByTimeAsync(100);
    expect(reads.count).toBe(2);
    await vi.advanceTimersByTimeAsync(199);
    expect(reads.count).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.count).toBe(3);
    await vi.advanceTimersByTimeAsync(800);
    expect(reads.count).toBe(5);
  });

  it("stops reading once the approval leaves the projection", async () => {
    const { reads, describer } = runtime(Number.POSITIVE_INFINITY, false);
    describer.see(waiting("a1"), () => false);
    await vi.advanceTimersByTimeAsync(150);
    reads.waiting = [];
    describer.see(waiting(), () => false);
    const after = reads.count;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads.count).toBe(after);
    expect(describer.asked.has("a1")).toBe(false);
  });

  it("stops reading when the session closes", async () => {
    const { reads, describer } = runtime(Number.POSITIVE_INFINITY, true);
    describer.see(waiting("a1"), () => false);
    await vi.advanceTimersByTimeAsync(150);
    describer.stop();
    const after = reads.count;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads.count).toBe(after);
  });

  it("schedules no read for an approval seen after the session closed", async () => {
    const { reads, describer } = runtime(Number.POSITIVE_INFINITY, false);
    describer.stop();
    describer.see(waiting("a1"), () => false);
    const after = reads.count;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads.count).toBe(after);
  });
});
