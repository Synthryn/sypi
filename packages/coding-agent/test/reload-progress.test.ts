import { type TUI, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReloadProgressComponent } from "../src/modes/interactive/components/reload-progress.ts";
import { MotionRuntime, RELOAD_MOTION } from "../src/modes/interactive/motion-runtime.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

describe("reload progress", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the composer footprint and renders a bar at 20 columns", () => {
    initTheme("dark", false);
    const requestRender = vi.fn<TUI["requestRender"]>();
    const progress = new ReloadProgressComponent({ requestRender }, new MotionRuntime("none"));

    const lines = progress.render(20);

    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(" ".repeat(20));
    expect(lines[2]).toBe(" ".repeat(20));
    expect(lines[1]).toContain("reloading");
    expect(lines[1]).toContain("█");
    expect(lines[1]).toContain("░");
    expect(lines[1]).not.toContain("%");
    expect(visibleWidth(lines[1] ?? "")).toBe(20);
    expect(requestRender).not.toHaveBeenCalled();
    progress.dispose();
  });

  it("moves the pulse and stops repainting after disposal", () => {
    initTheme("dark", false);
    vi.useFakeTimers();
    const requestRender = vi.fn<TUI["requestRender"]>();
    const progress = new ReloadProgressComponent({ requestRender }, new MotionRuntime("full"));
    const first = progress.render(80)[1];

    vi.advanceTimersByTime(RELOAD_MOTION.periodMs);

    expect(progress.render(80)[1]).not.toBe(first);
    expect(requestRender).toHaveBeenCalledTimes(1);
    progress.dispose();
    const renderCount = requestRender.mock.calls.length;
    vi.advanceTimersByTime(RELOAD_MOTION.periodMs * 2);
    expect(requestRender).toHaveBeenCalledTimes(renderCount);
  });
});
