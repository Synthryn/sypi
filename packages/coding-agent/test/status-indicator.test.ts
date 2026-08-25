import type { TUI } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  IdleStatus,
  RetryStatusIndicator,
  WorkingStatusIndicator,
} from "../src/modes/interactive/components/status-indicator.ts";
import { STATUS_MOTION } from "../src/modes/interactive/motion-runtime.ts";
import { initTheme, theme } from "../src/modes/interactive/theme/theme.ts";

describe("status indicators", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps idle status at the same height as status indicators", () => {
    const idleStatus = new IdleStatus();

    const lines = idleStatus.render(20);
    expect(lines).toHaveLength(2);
    expect(lines).toEqual([" ".repeat(20), " ".repeat(20)]);
  });

  it("disposes retry countdown updates", () => {
    initTheme("dark");
    vi.useFakeTimers();
    const requestRender = vi.fn<TUI["requestRender"]>();
    const tui = { requestRender } as unknown as TUI;
    const indicator = new RetryStatusIndicator(tui, 1, 3, 1000);
    const callsBeforeDispose = requestRender.mock.calls.length;

    indicator.dispose();
    vi.advanceTimersByTime(2000);

    expect(requestRender).toHaveBeenCalledTimes(callsBeforeDispose);
  });

  it("sweeps a small highlight through the working label", () => {
    initTheme("dark");
    vi.useFakeTimers();
    const requestRender = vi.fn<TUI["requestRender"]>();
    const tui = { requestRender } as unknown as TUI;
    const indicator = new WorkingStatusIndicator(tui, "working", {
      frames: ["●", "●"],
    });

    const first = indicator.render(40)[1] ?? "";
    vi.advanceTimersByTime(STATUS_MOTION.periodMs * 2);
    const next = indicator.render(40)[1] ?? "";

    expect(next).toContain(theme.fg("text", "WO"));
    expect(next).not.toContain("\x1b[7m");
    expect(next).not.toBe(first);
    for (let elapsed = STATUS_MOTION.periodMs; elapsed < 4_000; elapsed += STATUS_MOTION.periodMs) {
      vi.advanceTimersByTime(STATUS_MOTION.periodMs);
    }
    expect(indicator.render(40)[1]).not.toBe(next);
    indicator.dispose();
  });
});
