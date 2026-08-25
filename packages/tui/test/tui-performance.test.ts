import assert from "node:assert";
import { describe, it } from "node:test";
import { type Component, TUI } from "../src/tui.ts";
import { RecordingTerminal } from "./recording-terminal.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class PerformanceComponent implements Component {
  lines = ["old row"];

  render(_width: number): string[] {
    return this.lines;
  }

  invalidate(): void {}
}

class SlowSelfSchedulingComponent implements Component {
  renders = 0;
  readonly renderTimes: number[] = [];
  private readonly requestRender: () => void;

  constructor(requestRender: () => void) {
    this.requestRender = requestRender;
  }

  render(): string[] {
    this.renders += 1;
    this.renderTimes.push(performance.now());
    if (this.renders === 1) this.requestRender();
    const deadline = performance.now() + 24;
    while (performance.now() < deadline) {
      // Keep the first frame over budget so the follow-up schedule is observable.
    }
    return ["slow frame"];
  }

  invalidate(): void {}
}

void describe("TUI performance metrics", () => {
  void it("records full application paints only while enabled", async () => {
    const terminal = new VirtualTerminal(40, 8);
    const tui = new TUI(terminal);
    const component = new PerformanceComponent();
    tui.addChild(component);
    tui.setApplicationViewport(true);
    tui.setPerformanceMetricsEnabled(true);

    tui.start();
    await terminal.waitForRender();

    const measured = tui.getPerformanceMetrics();
    assert.strictEqual(measured.renderCount, 1);
    assert.strictEqual(measured.fullRedraws, 1);
    assert.ok(measured.totalRenderMs >= 0);
    assert.ok(measured.maxRenderMs >= 0);

    tui.setPerformanceMetricsEnabled(false);
    component.lines = ["new row"];
    tui.requestRender(true);
    await terminal.waitForRender();
    assert.deepStrictEqual(tui.getPerformanceMetrics(), measured);
    tui.dispose();
  });

  void it("does not immediately repaint after an over-budget frame", async () => {
    const terminal = new VirtualTerminal(40, 8);
    const tui = new TUI(terminal);
    const component = new SlowSelfSchedulingComponent(() => tui.requestRender());
    tui.addChild(component);
    tui.setApplicationViewport(true);
    tui.setPerformanceMetricsEnabled(true);

    tui.start();
    await tui.waitForRenderForTest();
    const firstRenderCount = tui.getPerformanceMetrics().renderCount;
    await tui.waitForRenderForTest();
    assert.ok(tui.getPerformanceMetrics().renderCount > firstRenderCount);
    assert.ok((component.renderTimes[1] ?? 0) - (component.renderTimes[0] ?? 0) >= 8);
    tui.dispose();
  });

  void it("updates only changed rows in the application viewport", async () => {
    const terminal = new RecordingTerminal(40, 8);
    const tui = new TUI(terminal);
    const component = new PerformanceComponent();
    tui.addChild(component);
    tui.setApplicationViewport(true);

    tui.start();
    await tui.waitForRenderForTest();
    terminal.writes.length = 0;

    component.lines = ["new row"];
    tui.requestRender();
    await tui.waitForRenderForTest();

    const repaint = terminal.writes.join("");
    assert.ok(repaint.includes("new row"));
    assert.ok(!repaint.includes("old row"));
    assert.ok(repaint.includes("\x1b[2K"));
    assert.ok(!repaint.includes("\x1b[2J"));
    tui.dispose();
  });
});
