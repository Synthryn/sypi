import assert from "node:assert";
import { describe, it } from "node:test";
import type { Terminal } from "../src/terminal.ts";
import { type Component, Container, type Focusable, TUI, TuiDisposedError } from "../src/tui.ts";

class RecordingTerminal implements Terminal {
  columns = 80;
  rows = 24;
  kittyProtocolActive = false;
  starts = 0;
  stops = 0;
  showCursorCalls = 0;
  writes: string[] = [];
  throwOnShowCursor = false;
  throwOnStart = false;
  inputMode: "cooked" | "raw" = "cooked";
  private input: ((data: string) => void) | undefined;
  private resize: (() => void) | undefined;
  private lastInput: ((data: string) => void) | undefined;
  private lastResize: (() => void) | undefined;

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.starts += 1;
    this.input = onInput;
    this.resize = onResize;
    this.lastInput = onInput;
    this.lastResize = onResize;
    this.inputMode = "raw";
    if (this.throwOnStart) throw new Error("input acquisition failed");
  }

  stop(): void {
    this.stops += 1;
    this.input = undefined;
    this.resize = undefined;
    this.inputMode = "cooked";
  }

  async drainInput(): Promise<void> {}

  write(data: string): void {
    this.writes.push(data);
  }

  moveBy(_lines: number): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(_title: string): void {}
  setProgress(_active: boolean): void {}
  hideCursor(): void {}

  showCursor(): void {
    this.showCursorCalls += 1;
    if (this.throwOnShowCursor) throw new Error("cursor restore failed");
  }

  sendInput(data: string): void {
    this.input?.(data);
  }

  sendResize(): void {
    this.resize?.();
  }

  sendStaleInput(data: string): void {
    this.lastInput?.(data);
  }

  sendStaleResize(): void {
    this.lastResize?.();
  }
}

class TrackedComponent implements Component, Focusable {
  focused = false;
  disposals = 0;
  inputs: string[] = [];
  renders = 0;
  private readonly disposalError: Error | undefined;

  constructor(disposalError?: Error) {
    this.disposalError = disposalError;
  }

  render(): string[] {
    this.renders += 1;
    return ["tracked"];
  }

  invalidate(): void {}

  handleInput(data: string): void {
    this.inputs.push(data);
  }

  dispose(): void {
    this.disposals += 1;
    if (this.disposalError) throw this.disposalError;
  }
}

class TimedComponent implements Component {
  disposals = 0;
  ticks = 0;
  private readonly timer: NodeJS.Timeout;

  constructor(requestRender: () => void) {
    this.timer = setInterval(() => {
      this.ticks += 1;
      requestRender();
    }, 10);
  }

  render(): string[] {
    return ["timed"];
  }

  invalidate(): void {}

  dispose(): void {
    this.disposals += 1;
    clearInterval(this.timer);
  }
}

const POINTER_TRACKING_OFF = "\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l";
const POINTER_TRACKING_CLICK = "\x1b[?1003l\x1b[?1002l\x1b[?1000h\x1b[?1006h";

function nextTurn(): Promise<void> {
  return new Promise((resolve) => process.nextTick(resolve));
}

async function settleRender(): Promise<void> {
  await nextTurn();
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
}

void describe("TUI lifecycle", () => {
  void it("rolls back failed input acquisition before a clean restart", () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const component = new TrackedComponent();
    tui.addChild(component);
    tui.setFocus(component);
    terminal.throwOnStart = true;

    assert.throws(() => tui.start(), /one or more TUI start operations failed/);
    assert.strictEqual(terminal.inputMode, "cooked");
    assert.strictEqual(terminal.stops, 1);
    terminal.sendStaleInput("stale");
    assert.deepStrictEqual(component.inputs, []);

    terminal.throwOnStart = false;
    tui.start();
    terminal.sendInput("fresh");
    assert.deepStrictEqual(component.inputs, ["fresh"]);
    tui.stop();
    assert.strictEqual(terminal.inputMode, "cooked");
  });

  void it("pauses reversibly without losing tree, focus, or application subscriptions", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const component = new TrackedComponent();
    let listenerCalls = 0;
    tui.addChild(component);
    tui.setFocus(component);
    tui.addInputListener((data) => {
      listenerCalls += 1;
      return { data: data.toUpperCase() };
    });

    tui.start();
    terminal.sendInput("a");
    const pendingProbe = tui.queryTerminalBackgroundColor({ timeoutMs: 60_000 });
    tui.stop();
    tui.stop();

    assert.strictEqual(await pendingProbe, undefined);
    assert.strictEqual(component.disposals, 0);
    assert.strictEqual(component.focused, true);
    assert.deepStrictEqual(component.inputs, ["A"]);

    tui.start();
    terminal.sendInput("b");
    await settleRender();
    assert.deepStrictEqual(component.inputs, ["A", "B"]);
    assert.strictEqual(listenerCalls, 2);
    assert.ok(component.renders > 0);
    assert.strictEqual(terminal.starts, 2);
    assert.strictEqual(terminal.stops, 1);
    tui.dispose();
  });

  void it("disarms mouse tracking on restore even when the TUI never armed it", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const component = new TrackedComponent();
    tui.addChild(component);
    tui.setFocus(component);
    tui.start();
    await settleRender();

    // No pointer regions → policy stays "none": tracking is never armed,
    // yet a board may still have armed the terminal directly. Restore must
    // always write the full disarm sequence so no SGR reports leak to the
    // shell, and the write is idempotent across stop/dispose.
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_CLICK));
    tui.stop();
    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));
    const offWrites = terminal.writes.filter((write) => write === POINTER_TRACKING_OFF);
    tui.dispose();
    assert.strictEqual(
      terminal.writes.filter((write) => write === POINTER_TRACKING_OFF).length,
      offWrites.length,
    );
  });

  void it("keeps detach reusable and permanently disposes nested children once", (context) => {
    context.mock.timers.enable({ apis: ["setInterval"] });
    try {
      const firstParent = new Container();
      const secondParent = new Container();
      let paintRequests = 0;
      const timed = new TimedComponent(() => {
        paintRequests += 1;
      });
      firstParent.addChild(timed);
      firstParent.removeChild(timed);
      secondParent.addChild(timed);
      secondParent.clear();
      assert.strictEqual(timed.disposals, 0);

      firstParent.addChild(timed);
      context.mock.timers.tick(10);
      assert.strictEqual(timed.ticks, 1);
      firstParent.disposeChildren();
      firstParent.disposeChildren();
      context.mock.timers.tick(100);

      assert.strictEqual(timed.disposals, 1);
      assert.strictEqual(timed.ticks, 1);
      assert.strictEqual(paintRequests, 1);
      assert.deepStrictEqual(firstParent.children, []);
    } finally {
      context.mock.timers.reset();
    }
  });

  void it("tears down all resources after failures and rejects every late callback", async (context) => {
    context.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    try {
      const terminal = new RecordingTerminal();
      const tui = new TUI(terminal);
      const nested = new Container();
      const throwing = new TrackedComponent(new Error("child disposal failed"));
      const later = new TrackedComponent();
      const timed = new TimedComponent(() => tui.requestRender(true));
      nested.addChild(throwing);
      nested.addChild(later);
      nested.addChild(timed);
      tui.addChild(nested);
      tui.showOverlay(later);
      tui.setFocus(throwing);
      tui.setTerminalColorSchemeNotifications(true);
      tui.start();
      const pendingProbe = tui.queryTerminalColorScheme({ timeoutMs: 60_000 }).then((scheme) => {
        tui.requestRender(true);
        return scheme;
      });
      tui.requestRender(true);
      terminal.throwOnShowCursor = true;

      let teardownError: unknown;
      try {
        tui.dispose();
      } catch (error: unknown) {
        teardownError = error;
      }

      assert.ok(teardownError instanceof AggregateError);
      assert.deepStrictEqual(
        teardownError.errors.map((error: unknown) =>
          error instanceof Error ? error.message : String(error),
        ),
        ["child disposal failed", "cursor restore failed"],
      );
      assert.strictEqual(await pendingProbe, undefined);
      assert.strictEqual(throwing.disposals, 1);
      assert.strictEqual(later.disposals, 1);
      assert.strictEqual(timed.disposals, 1);
      assert.strictEqual(throwing.focused, false);
      assert.strictEqual(terminal.stops, 1);
      assert.strictEqual(terminal.showCursorCalls, 1);
      assert.ok(terminal.writes.includes("\x1b[?2031l"));

      const writesAfterTeardown = terminal.writes.length;
      terminal.sendInput("late");
      terminal.sendResize();
      terminal.sendStaleInput("late");
      terminal.sendStaleResize();
      tui.requestRender();
      tui.requestRender(true);
      context.mock.timers.tick(100_000);
      await nextTurn();
      assert.strictEqual(terminal.writes.length, writesAfterTeardown);
      assert.strictEqual(timed.ticks, 0);
      assert.strictEqual(await tui.queryTerminalBackgroundColor({ timeoutMs: 1 }), undefined);
      assert.throws(() => tui.start(), TuiDisposedError);
      tui.dispose();
    } finally {
      context.mock.timers.reset();
    }
  });
});
