import assert from "node:assert";
import { describe, it } from "node:test";
import {
  type Component,
  parseOsc11BackgroundColor,
  parseTerminalColorSchemeReport,
  type Terminal,
  TUI,
} from "../src/index.ts";

class TestTerminal implements Terminal {
  private inputHandler?: (data: string) => void;
  private resizeHandler?: () => void;
  private readonly columnCount: number;
  private readonly rowCount: number;
  readonly writes: string[] = [];

  constructor(columnCount = 80, rowCount = 24) {
    this.columnCount = columnCount;
    this.rowCount = rowCount;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.inputHandler = onInput;
    this.resizeHandler = onResize;
  }

  stop(): void {
    this.inputHandler = undefined;
    this.resizeHandler = undefined;
  }

  async drainInput(_maxMs?: number, _idleMs?: number): Promise<void> {}

  write(data: string): void {
    this.writes.push(data);
  }

  get columns(): number {
    return this.columnCount;
  }

  get rows(): number {
    return this.rowCount;
  }

  get kittyProtocolActive(): boolean {
    return false;
  }

  moveBy(_lines: number): void {}

  hideCursor(): void {}

  showCursor(): void {}

  clearLine(): void {}

  clearFromCursor(): void {}

  clearScreen(): void {}

  setTitle(_title: string): void {}

  setProgress(_active: boolean): void {}

  sendInput(data: string): void {
    this.inputHandler?.(data);
  }

  sendResize(): void {
    this.resizeHandler?.();
  }
}

class InputRecorder implements Component {
  readonly inputs: string[] = [];

  render(_width: number): string[] {
    return [];
  }

  handleInput(data: string): void {
    this.inputs.push(data);
  }

  invalidate(): void {}
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

void describe("parseOsc11BackgroundColor", () => {
  void it("parses 16-bit OSC 11 rgb responses", () => {
    assert.deepStrictEqual(parseOsc11BackgroundColor("\x1b]11;rgb:0000/8000/ffff\x07"), {
      r: 0,
      g: 128,
      b: 255,
    });
  });

  void it("parses OSC 11 hex responses", () => {
    assert.deepStrictEqual(parseOsc11BackgroundColor("\x1b]11;#ffffff\x1b\\"), {
      r: 255,
      g: 255,
      b: 255,
    });
    assert.deepStrictEqual(parseOsc11BackgroundColor("\x1b]11;#000000\x07"), { r: 0, g: 0, b: 0 });
  });

  void it("rejects non-strict OSC 11 responses", () => {
    assert.strictEqual(parseOsc11BackgroundColor(`x\x1b]11;#ffffff\x07`), undefined);
    assert.strictEqual(parseOsc11BackgroundColor("\x1b]10;#ffffff\x07"), undefined);
    assert.strictEqual(parseOsc11BackgroundColor("\x1b]11;#ffffff\x07x"), undefined);
  });
});

void describe("parseTerminalColorSchemeReport", () => {
  void it("parses color scheme reports", () => {
    assert.strictEqual(parseTerminalColorSchemeReport("\x1b[?997;1n"), "dark");
    assert.strictEqual(parseTerminalColorSchemeReport("\x1b[?997;2n"), "light");
    assert.strictEqual(parseTerminalColorSchemeReport("\x1b[?997;3n"), undefined);
    assert.strictEqual(parseTerminalColorSchemeReport("\x1b[?996n"), undefined);
    assert.strictEqual(parseTerminalColorSchemeReport("x\x1b[?997;1n"), undefined);
  });
});

void describe("TUI.queryTerminalBackgroundColor", () => {
  void it("writes OSC 11 query and resolves with the parsed RGB reply", async () => {
    const terminal = new TestTerminal();
    const tui = new TUI(terminal);
    tui.start();
    try {
      const query = tui.queryTerminalBackgroundColor({ timeoutMs: 1000 });
      assert.ok(terminal.writes.includes("\x1b]11;?\x07"));

      terminal.sendInput("\x1b]11;#ffffff\x07");

      assert.deepStrictEqual(await query, { r: 255, g: 255, b: 255 });
    } finally {
      tui.stop();
    }
  });

  void it("consumes OSC 11 replies before input listeners and focused component dispatch", async () => {
    const terminal = new TestTerminal();
    const tui = new TUI(terminal);
    const component = new InputRecorder();
    const listenerInputs: string[] = [];
    tui.addChild(component);
    tui.setFocus(component);
    tui.addInputListener((data) => {
      listenerInputs.push(data);
      return undefined;
    });
    tui.start();
    try {
      const query = tui.queryTerminalBackgroundColor({ timeoutMs: 1000 });

      terminal.sendInput("\x1b]11;#000000\x07");

      assert.deepStrictEqual(await query, { r: 0, g: 0, b: 0 });
      assert.deepStrictEqual(listenerInputs, []);
      assert.deepStrictEqual(component.inputs, []);
    } finally {
      tui.stop();
    }
  });

  void it("consumes unparseable strict OSC 11 replies and resolves undefined", async () => {
    const terminal = new TestTerminal();
    const tui = new TUI(terminal);
    const component = new InputRecorder();
    const listenerInputs: string[] = [];
    tui.addChild(component);
    tui.setFocus(component);
    tui.addInputListener((data) => {
      listenerInputs.push(data);
      return undefined;
    });
    tui.start();
    try {
      const query = tui.queryTerminalBackgroundColor({ timeoutMs: 1000 });

      terminal.sendInput("\x1b]11;not-a-color\x07");

      assert.strictEqual(await query, undefined);
      assert.deepStrictEqual(listenerInputs, []);
      assert.deepStrictEqual(component.inputs, []);
    } finally {
      tui.stop();
    }
  });

  void it("dispatches non-matching input normally while waiting for an OSC 11 reply", async () => {
    const terminal = new TestTerminal();
    const tui = new TUI(terminal);
    const component = new InputRecorder();
    const listenerInputs: string[] = [];
    tui.addChild(component);
    tui.setFocus(component);
    tui.addInputListener((data) => {
      listenerInputs.push(data);
      return undefined;
    });
    tui.start();
    try {
      let settled = false;
      const query = tui.queryTerminalBackgroundColor({ timeoutMs: 1000 }).then((rgb) => {
        settled = true;
        return rgb;
      });

      terminal.sendInput("x");
      await Promise.resolve();

      assert.strictEqual(settled, false);
      assert.deepStrictEqual(listenerInputs, ["x"]);
      assert.deepStrictEqual(component.inputs, ["x"]);

      terminal.sendInput("\x1b]11;#ffffff\x07");
      assert.deepStrictEqual(await query, { r: 255, g: 255, b: 255 });
    } finally {
      tui.stop();
    }
  });

  void it("keeps consuming a late OSC 11 reply after timeout", async () => {
    const terminal = new TestTerminal();
    const tui = new TUI(terminal);
    const component = new InputRecorder();
    const listenerInputs: string[] = [];
    tui.addChild(component);
    tui.setFocus(component);
    tui.addInputListener((data) => {
      listenerInputs.push(data);
      return undefined;
    });
    tui.start();
    try {
      const query = tui.queryTerminalBackgroundColor({ timeoutMs: 1 });
      await wait(5);

      assert.strictEqual(await query, undefined);

      terminal.sendInput("\x1b]11;#ffffff\x07");

      assert.deepStrictEqual(listenerInputs, []);
      assert.deepStrictEqual(component.inputs, []);
    } finally {
      tui.stop();
    }
  });
});

void describe("TUI.setTerminalBackgroundColor", () => {
  void it("applies the canvas color while active and restores the terminal default", () => {
    const terminal = new TestTerminal();
    const tui = new TUI(terminal);
    const first = "\x1b]11;rgb:15/12/1f\x1b\\";
    const second = "\x1b]11;rgb:1a/1b/26\x1b\\";
    const reset = "\x1b]111\x1b\\";

    tui.setTerminalBackgroundColor({ r: 21, g: 18, b: 31 });
    assert.ok(!terminal.writes.includes(first));
    tui.start();
    assert.strictEqual(terminal.writes.filter((write) => write === first).length, 1);

    tui.setTerminalBackgroundColor({ r: 21, g: 18, b: 31 });
    assert.strictEqual(terminal.writes.filter((write) => write === first).length, 1);
    tui.setTerminalBackgroundColor({ r: 26, g: 27, b: 38 });
    assert.strictEqual(terminal.writes.filter((write) => write === second).length, 1);

    tui.stop();
    assert.strictEqual(terminal.writes.filter((write) => write === reset).length, 1);
    tui.start();
    assert.strictEqual(terminal.writes.filter((write) => write === second).length, 2);
    tui.setTerminalBackgroundColor(undefined);
    assert.strictEqual(terminal.writes.filter((write) => write === reset).length, 2);
    tui.stop();
    assert.strictEqual(terminal.writes.filter((write) => write === reset).length, 2);
  });

  void it("rejects invalid color channels", () => {
    const tui = new TUI(new TestTerminal());
    assert.throws(
      () => tui.setTerminalBackgroundColor({ r: 256, g: 0, b: 0 }),
      /red channel must be an integer from 0 to 255/,
    );
  });
});
