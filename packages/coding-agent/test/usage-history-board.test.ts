import { visibleWidth, type RenderContext, type RenderedRegion } from "@synthryn/sypi-tui";
import { describe, expect, it, vi } from "vitest";
import type { LocalUsageHistory, LocalUsageRun } from "../src/core/local-usage-history.ts";
import type { BoundTheme } from "../src/core/tui/span.ts";
import {
  createUsageHistoryBoard,
  usageHistoryLegend,
} from "../src/modes/interactive/components/usage-history-board.ts";

const theme: BoundTheme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};

function pointerContext(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  return {
    publish: (region): void => {
      regions.push({ ...region, row: region.row + row, column: region.column + column });
    },
    offset: (rows, columns = 0) => pointerContext(regions, row + rows, column + columns),
  };
}

function run(index: number): LocalUsageRun {
  return {
    startedAt: Date.UTC(2026, 7, 13, 12, index),
    endedAt: Date.UTC(2026, 7, 13, 12, index, 30),
    provider: `provider-${index}`,
    model: `model-${index}`,
    turnCount: index + 1,
    toolCallCount: index + 2,
    costUsd: index / 100,
    inputTokens: 100 + index,
    outputTokens: 20 + index,
    cacheReadTokens: 10,
    cacheWriteTokens: 5,
  };
}

function ready(runCount = 8): Extract<LocalUsageHistory, { readonly status: "ready" }> {
  const runs = Array.from({ length: runCount }, (_, index) => run(index));
  return {
    status: "ready",
    totals: {
      runCount,
      completedRunCount: runCount,
      durationMs: runCount * 30_000,
      turnCount: runs.reduce((total, item) => total + item.turnCount, 0),
      toolCallCount: runs.reduce((total, item) => total + item.toolCallCount, 0),
      costUsd: runs.reduce((total, item) => total + item.costUsd, 0),
      inputTokens: runs.reduce((total, item) => total + item.inputTokens, 0),
      outputTokens: runs.reduce((total, item) => total + item.outputTokens, 0),
      cacheReadTokens: runs.reduce((total, item) => total + item.cacheReadTokens, 0),
      cacheWriteTokens: runs.reduce((total, item) => total + item.cacheWriteTokens, 0),
    },
    runs,
  };
}

describe("usage history board", () => {
  it("shows local totals and recent run details", () => {
    const board = createUsageHistoryBoard({
      history: ready(2),
      telemetryEnabled: true,
      theme,
      done: () => undefined,
    });

    const rendered = board.renderViewport?.(80, 16).join("\n") ?? "";

    expect(rendered).toContain("recording on · local only");
    expect(rendered).toContain("all recorded runs");
    expect(rendered).toContain("2 runs");
    expect(rendered).toContain("recent runs");
    expect(rendered).toContain("provider-0/model-0");
    expect(rendered).toContain("135 tokens");
  });

  it("keeps saved history visible while recording is disabled", () => {
    const board = createUsageHistoryBoard({
      history: ready(1),
      telemetryEnabled: false,
      theme,
      done: () => undefined,
    });

    const rendered = board.renderViewport?.(60, 16).join("\n") ?? "";
    expect(rendered).toContain("recording off · saved history only");
    expect(rendered).toContain("provider-0/model-0");
  });

  it("renders disabled, empty, and unavailable states with remedies", () => {
    const disabled = createUsageHistoryBoard({
      history: { status: "missing" },
      telemetryEnabled: false,
      theme,
      done: () => undefined,
    });
    expect(disabled.render(80).join("\n")).toContain("/settings diagnostics");

    const empty = createUsageHistoryBoard({
      history: { status: "ready", totals: ready(0).totals, runs: [] },
      telemetryEnabled: true,
      theme,
      done: () => undefined,
    });
    expect(empty.render(80).join("\n")).toContain("usage: local history is empty");

    const unavailable = createUsageHistoryBoard({
      history: { status: "unavailable", error: "database disk image is malformed" },
      telemetryEnabled: true,
      theme,
      done: () => undefined,
    });
    expect(unavailable.render(80).join("\n")).toContain("database disk image is malformed");
  });

  it("scrolls with keyboard and mouse and dismisses safely", () => {
    const done = vi.fn<() => void>();
    const requestRender = vi.fn<() => void>();
    const board = createUsageHistoryBoard({
      history: ready(),
      telemetryEnabled: true,
      theme,
      done,
      requestRender,
    });
    const regions: RenderedRegion[] = [];
    const initial = board.renderViewport?.(60, 12, pointerContext(regions)).join("\n") ?? "";
    expect(initial).toContain("(1-");
    const region = regions.find((candidate) => candidate.id === "usage-history-scroll");
    expect(region).toBeDefined();
    expect(region?.wheelOnly).toBe(true);

    region?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(board.renderViewport?.(60, 12).join("\n")).toContain("(2-");
    board.handleInput("\x1b[6~");
    expect(requestRender).toHaveBeenCalled();

    region?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    board.handleInput("\x1b");
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("fits a 20-column terminal with a complete compact legend", () => {
    const contentWidth = 14;
    const board = createUsageHistoryBoard({
      history: ready(),
      telemetryEnabled: true,
      theme,
      done: () => undefined,
    });
    const lines = board.renderViewport?.(contentWidth, 18) ?? [];
    const legend = usageHistoryLegend(contentWidth);

    expect(lines.every((line) => visibleWidth(line) <= contentWidth)).toBe(true);
    expect(legend.every((line) => visibleWidth(line) <= contentWidth)).toBe(true);
    expect(legend[0]).toContain("↑↓");
    expect(legend[0]).toContain("pg");
    expect(legend[0]).toContain("wh");
    expect(legend[0]).toContain("esc");
  });
});
