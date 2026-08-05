import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import type { PointerIntent, RenderContext } from "../src/pointer-regions.ts";
import type { Terminal } from "../src/terminal.ts";
import { TUI, type Component } from "../src/tui.ts";
import { defaultEditorTheme } from "./test-themes.ts";

const POINTER_TRACKING_OFF = "\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l";
const POINTER_TRACKING_CLICK = "\x1b[?1003l\x1b[?1002l\x1b[?1000h\x1b[?1006h";

/** Default first binding for tui.pointer.textSelection. */
const TOGGLE_F2 = "\x1bOQ";
/** Second binding, for terminals whose function row is captured by the OS. */
const TOGGLE_SHIFT_CTRL_S = "\x1b[115;6u";

class RecordingTerminal implements Terminal {
  columns: number;
  rows: number;
  readonly kittyProtocolActive = false;
  readonly writes: string[] = [];
  private input: ((data: string) => void) | undefined;
  private resizeHandler: (() => void) | undefined;

  constructor(columns = 60, rows = 8) {
    this.columns = columns;
    this.rows = rows;
  }

  start(input: (data: string) => void, onResize: () => void): void {
    this.input = input;
    this.resizeHandler = onResize;
  }

  stop(): void {
    this.input = undefined;
    this.resizeHandler = undefined;
  }

  async drainInput(): Promise<void> {}

  write(data: string): void {
    this.writes.push(data);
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
    this.input?.(data);
  }

  resize(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.resizeHandler?.();
  }
}

class SelectableSurface implements Component {
  readonly intents: PointerIntent[] = [];

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "selectable-surface",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 2,
      supportsDrag: true,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["transcript line one", "transcript line two"];
  }

  invalidate(): void {}
}

class BoardPane implements Component {
  render(): string[] {
    return ["board pane content"];
  }

  invalidate(): void {}
}

/** Stands in for the statusline, whose per-second tick repaints the frame. */
class TickingStatus implements Component {
  private ticks = 0;

  tick(): void {
    this.ticks += 1;
  }

  render(): string[] {
    return [`tick ${this.ticks}`];
  }

  invalidate(): void {}
}

/** Waits for any render the preceding action triggered to actually paint, via
 * TUI's own completion hook rather than racing its throttle with a timer. */
async function settleFrame(tui: TUI): Promise<void> {
  await tui.waitForRenderForTest();
}

/** Everything the terminal was told to draw, with tracking sequences included. */
function painted(terminal: RecordingTerminal): string {
  return terminal.writes.join("");
}

void describe("TUI text selection mode", () => {
  void it("releases mouse tracking to the terminal and re-arms it on exit", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const surface = new SelectableSurface();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(surface);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame(tui);

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.writes.length = 0;

    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), true);
    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));

    // Any report that still arrives mid-handoff must not reach the surface.
    terminal.sendInput("\x1b[<0;1;1M");
    const kinds = (): string[] => surface.intents.map((intent) => intent.kind);
    assert.deepStrictEqual(kinds(), []);

    terminal.writes.length = 0;
    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), false);
    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(kinds(), ["activate"]);
    tui.stop();
  });

  void it("toggles from the alternate binding too", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(new SelectableSurface());
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame(tui);

    terminal.sendInput(TOGGLE_SHIFT_CTRL_S);
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), true);
    tui.stop();
  });

  void it("ends the mode on typed text and still delivers the keystroke", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(new SelectableSurface());
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame(tui);

    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);
    terminal.sendInput("h");
    terminal.sendInput("i");

    assert.strictEqual(editor.getText(), "hi");
    assert.strictEqual(tui.isTextSelectionMode(), false);
    tui.stop();
  });

  void it("survives escape-sequence chatter that is not a keystroke", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(new SelectableSurface());
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame(tui);

    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);
    // Focus in/out reports arrive whenever the user clicks into the window to
    // start a selection; they must not hand the mouse back mid-drag.
    terminal.sendInput("\x1b[O");
    terminal.sendInput("\x1b[I");

    assert.strictEqual(tui.isTextSelectionMode(), true);
    tui.stop();
  });

  void it("leaves the mode on escape without spending the cancel binding", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    let cancels = 0;
    tui.addChild(new SelectableSurface());
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setCancelKeyMatcher((data) => data === "\x1b");
    tui.registerCancelClaim({
      rung: "request",
      isActive: () => true,
      settle: () => {
        cancels += 1;
      },
    });
    tui.start();
    await settleFrame(tui);

    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);
    terminal.sendInput("\x1b");
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), false);
    assert.strictEqual(cancels, 0);

    // Escape resumes its normal duty once the mode is gone.
    terminal.sendInput("\x1b");
    assert.strictEqual(cancels, 1);
    tui.stop();
  });

  void it("advertises the way out on the bottom row of the application frame", async () => {
    const terminal = new RecordingTerminal(110, 8);
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(new SelectableSurface());
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    terminal.writes.length = 0;
    tui.setTextSelectionMode(true);
    await settleFrame(tui);

    const frame = painted(terminal);
    assert.ok(frame.includes("text selection on"), frame);
    assert.ok(frame.includes("f2 or esc to exit"), frame);

    terminal.writes.length = 0;
    tui.setTextSelectionMode(false);
    await settleFrame(tui);
    assert.ok(!painted(terminal).includes("text selection on"));
    tui.stop();
  });

  void it("advertises the way out over a fullscreen board too", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame(tui);

    const handle = tui.showOverlay(new BoardPane(), { fullscreen: true });
    await settleFrame(tui);

    terminal.writes.length = 0;
    tui.setTextSelectionMode(true);
    await settleFrame(tui);

    const frame = painted(terminal);
    assert.ok(frame.includes("text selection on"), frame);
    assert.ok(frame.includes(POINTER_TRACKING_OFF));
    handle.hide();
    tui.stop();
  });

  void it("shortens the banner instead of overflowing a narrow terminal", async () => {
    const terminal = new RecordingTerminal(24, 6);
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    terminal.writes.length = 0;
    tui.setTextSelectionMode(true);
    await settleFrame(tui);

    const frame = painted(terminal);
    assert.ok(frame.includes("select · f2/esc"), frame);
    assert.ok(!frame.includes("text selection on"));
    tui.stop();
  });

  void it("keeps a mid-width banner readable without the long instruction", async () => {
    const terminal = new RecordingTerminal(60, 8);
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    terminal.writes.length = 0;
    tui.setTextSelectionMode(true);
    await settleFrame(tui);

    const frame = painted(terminal);
    assert.ok(frame.includes("text selection on · paused · f2/esc exit"), frame);
    tui.stop();
  });

  void it("holds the frame still so a repaint cannot wipe the selection", async () => {
    const terminal = new RecordingTerminal(80, 8);
    const tui = new TUI(terminal);
    const ticker = new TickingStatus();
    tui.addChild(ticker);
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);
    terminal.writes.length = 0;

    // A statusline tick would otherwise rewrite every row of the frame.
    ticker.tick();
    tui.requestRender();
    await settleFrame(tui);
    assert.deepStrictEqual(terminal.writes, []);

    tui.setTextSelectionMode(false);
    await settleFrame(tui);
    assert.ok(painted(terminal).includes("tick 1"));
    tui.stop();
  });

  void it("repaints a resized frame even while the mode holds", async () => {
    const terminal = new RecordingTerminal(80, 8);
    const tui = new TUI(terminal);
    tui.addChild(new TickingStatus());
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);
    terminal.writes.length = 0;

    terminal.resize(60, 8);
    await settleFrame(tui);
    assert.ok(painted(terminal).includes("text selection on"));
    tui.stop();
  });

  void it("repaints on resume after the app was paused with the mode on", async () => {
    const terminal = new RecordingTerminal(80, 8);
    const tui = new TUI(terminal);
    tui.addChild(new TickingStatus());
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);

    // Ctrl+Z hands the terminal back; `fg` starts the same TUI again, and the
    // screen it returns to is whatever the shell left behind.
    tui.stop();
    terminal.writes.length = 0;
    tui.start();
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), true);
    assert.ok(painted(terminal).includes("text selection on"), painted(terminal));
    tui.stop();
  });

  void it("shows an overlay opened during the mode and spends its first escape on it", async () => {
    const terminal = new RecordingTerminal(80, 8);
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    let cancels = 0;
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setCancelKeyMatcher((data) => data === "\x1b");
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);
    terminal.writes.length = 0;

    const handle = tui.showOverlay(new BoardPane(), { fullscreen: true });
    const release = tui.registerCancelClaim({
      rung: "request",
      isActive: () => true,
      settle: () => {
        cancels += 1;
        handle.hide();
      },
    });
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), false);
    assert.ok(painted(terminal).includes("board pane content"), painted(terminal));

    terminal.sendInput("\x1b");
    await settleFrame(tui);
    assert.strictEqual(cancels, 1);

    release();
    tui.stop();
  });

  void it("paints a non-capturing overlay without ending the mode", async () => {
    const terminal = new RecordingTerminal(80, 8);
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);
    terminal.writes.length = 0;

    const handle = tui.showOverlay(new BoardPane(), { nonCapturing: true, row: 0, col: 0 });
    await settleFrame(tui);

    assert.strictEqual(tui.isTextSelectionMode(), true);
    assert.ok(painted(terminal).includes("board pane content"), painted(terminal));

    // Taking it away must not leave its cells behind under the frozen frame.
    terminal.writes.length = 0;
    handle.hide();
    await settleFrame(tui);
    assert.ok(!painted(terminal).includes("board pane content"), painted(terminal));
    tui.stop();
  });

  void it("notifies the host so its own chrome can follow the mode", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const changes: boolean[] = [];
    tui.onTextSelectionModeChange = (active) => changes.push(active);
    tui.addChild(new Editor(tui, defaultEditorTheme));
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    tui.setTextSelectionMode(true);
    tui.setTextSelectionMode(false);

    assert.deepStrictEqual(changes, [true, false]);
    tui.stop();
  });
});
