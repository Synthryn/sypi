import { afterEach, describe, expect, test, vi } from "vitest";
import { StreamingRenderGate } from "../src/modes/interactive/components/streaming-render-gate.ts";

describe("StreamingRenderGate", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("renders only the newest queued value at the configured cadence", () => {
    vi.useFakeTimers();
    let now = 0;
    const applied: string[] = [];
    let renderRequests = 0;
    const gate = new StreamingRenderGate(
      (value: string) => applied.push(value),
      () => {
        renderRequests += 1;
      },
      { intervalMs: 80, now: () => now },
    );

    gate.enqueue("first");
    vi.runOnlyPendingTimers();
    expect(applied).toEqual(["first"]);
    expect(renderRequests).toBe(1);

    now = 10;
    gate.enqueue("second");
    gate.enqueue("latest");
    vi.advanceTimersByTime(69);
    expect(applied).toEqual(["first"]);

    now = 90;
    vi.advanceTimersByTime(1);
    expect(applied).toEqual(["first", "latest"]);
    expect(renderRequests).toBe(2);
  });

  test("flushes final content and cancels a queued repaint", () => {
    vi.useFakeTimers();
    let now = 0;
    const applied: string[] = [];
    const gate = new StreamingRenderGate(
      (value: string) => applied.push(value),
      () => {},
      { intervalMs: 80, now: () => now },
    );

    gate.enqueue("initial");
    vi.runOnlyPendingTimers();
    now = 10;
    gate.enqueue("partial");
    gate.flush("final");
    vi.runOnlyPendingTimers();

    expect(applied).toEqual(["initial", "final"]);
  });

  test("clears pending content without applying it", () => {
    vi.useFakeTimers();
    const applied: string[] = [];
    const gate = new StreamingRenderGate(
      (value: string) => applied.push(value),
      () => {},
      { intervalMs: 80 },
    );

    gate.enqueue("discarded");
    gate.clear();
    vi.runOnlyPendingTimers();

    expect(applied).toEqual([]);
  });
});
