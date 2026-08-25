import assert from "node:assert";
import { describe, it } from "node:test";
import { Editor } from "../src/components/editor.ts";
import type { PointerIntent, RenderContext } from "../src/pointer-regions.ts";
import { POINTER_TRACKING_CLICK, TUI, type Component } from "../src/tui.ts";
import { RecordingTerminal } from "./recording-terminal.ts";
import { defaultEditorTheme } from "./test-themes.ts";

/** Default first binding for tui.pointer.textSelection. */
const TOGGLE_F2 = "\x1bOQ";
/** Second binding, for terminals whose function row is captured by the OS. */
const TOGGLE_SHIFT_CTRL_S = "\x1b[115;6u";

class SelectableSurface implements Component {
  readonly intents: PointerIntent[] = [];
  readonly inputLayer = {
    pointerPolicy: "click-only" as const,
    handleInput: (): void => {},
  };

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "selectable-surface",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 2,
      wheelOnly: true,
      supportsDrag: true,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["transcript line one", "transcript line two"];
  }

  invalidate(): void {}
}

class OverlappingSelectionSurface implements Component {
  readonly selectionIntents: PointerIntent[] = [];
  readonly actionIntents: PointerIntent[] = [];

  render(width: number, context?: RenderContext): string[] {
    const region = {
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 2,
      clickOnly: true,
      supportsDrag: true,
    } as const;
    context?.publish({
      id: "selection-surface",
      ...region,
      textSelectionSurface: true,
      handlePointer: (intent) => this.selectionIntents.push(intent),
    });
    context?.publish({
      id: "card-action",
      ...region,
      handlePointer: (intent) => this.actionIntents.push(intent),
    });
    return ["selectable card line", "selectable card detail"];
  }

  invalidate(): void {}
}

class FullFrameSelectionSurface implements Component {
  readonly intents: PointerIntent[] = [];

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "full-frame-selection",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 8,
      clickOnly: true,
      supportsDrag: true,
      textSelectionSurface: true,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return Array.from({ length: 8 }, (_, row) => `frame row ${row}`);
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
    return [`tick ${this.ticks}`, "statusline"];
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
  void it("passes the selection banner through the application line painter", async () => {
    const terminal = new RecordingTerminal(60, 8);
    const tui = new TUI(terminal);
    const themeText = "\x1b[38;2;1;2;3m";
    tui.addChild(new SelectableSurface());
    tui.setLinePainter((line, width) => `${themeText}${line.padEnd(width)}\x1b[39m`);
    tui.start();
    await settleFrame(tui);
    terminal.writes.length = 0;

    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);

    assert.ok(painted(terminal).includes(`${themeText}\x1b[7m`));
    tui.stop();
  });

  void it("keeps wheel and drag input available throughout copy mode", async () => {
    const terminal = new RecordingTerminal(60, 8);
    const tui = new TUI(terminal);
    const surface = new SelectableSurface();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(surface);
    tui.addChild(editor);
    tui.setFocus(surface);
    tui.start();
    await settleFrame(tui);

    const initiallyTracksPointer = terminal.writes.includes(POINTER_TRACKING_CLICK);
    terminal.writes.length = 0;

    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);

    const enteredCopyMode = tui.isTextSelectionMode();
    const copyModeTracksPointer = terminal.writes.includes(POINTER_TRACKING_CLICK);

    terminal.sendInput("\x1b[<64;1;1M");
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<32;2;2M");
    const capturedDrag = Reflect.get(tui, "pointerDragCapture") !== undefined;
    terminal.sendInput("\x1b[<0;1;1m");
    const kinds = (): string[] => surface.intents.map((intent) => intent.kind);
    const copyModeKinds = kinds();

    terminal.writes.length = 0;
    terminal.sendInput(TOGGLE_F2);
    await settleFrame(tui);

    const exitedCopyMode = !tui.isTextSelectionMode();
    const tracksPointerAfterExit = terminal.writes.includes(POINTER_TRACKING_CLICK);
    terminal.sendInput("\x1b[<0;1;1M");
    tui.stop();
    assert.ok(initiallyTracksPointer);
    assert.strictEqual(enteredCopyMode, true);
    assert.ok(copyModeTracksPointer);
    assert.ok(capturedDrag);
    assert.strictEqual(exitedCopyMode, true);
    assert.ok(tracksPointerAfterExit);
    assert.deepStrictEqual(copyModeKinds, ["scroll", "activate", "drag", "drag"]);
    assert.deepStrictEqual(kinds(), ["scroll", "activate", "drag", "drag", "activate"]);
  });

  void it("toggles from the alternate binding too", async () => {
    const terminal = new RecordingTerminal(60, 8);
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

  void it("routes copy-mode drags to the transcript surface above overlapping card actions", async () => {
    const terminal = new RecordingTerminal(60, 8);
    const tui = new TUI(terminal);
    const surface = new OverlappingSelectionSurface();
    tui.addChild(surface);
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<32;2;2M");
    terminal.sendInput("\x1b[<0;2;2m");

    assert.deepStrictEqual(
      surface.selectionIntents.map((intent) => intent.kind),
      ["activate", "drag", "drag"],
    );
    assert.deepStrictEqual(surface.actionIntents, []);
    tui.stop();
  });

  void it("makes the copy-mode banner row inert", async () => {
    const terminal = new RecordingTerminal(60, 8);
    const tui = new TUI(terminal);
    const surface = new FullFrameSelectionSurface();
    tui.addChild(surface);
    tui.setApplicationViewport(true);
    tui.start();
    await settleFrame(tui);

    tui.setTextSelectionMode(true);
    await settleFrame(tui);
    terminal.sendInput("\x1b[<0;1;8M");
    terminal.sendInput("\x1b[<0;1;8m");

    assert.deepStrictEqual(surface.intents, []);
    tui.stop();
  });

  void it("ends the mode on typed text and still delivers the keystroke", async () => {
    const terminal = new RecordingTerminal(60, 8);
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
    const terminal = new RecordingTerminal(60, 8);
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
    const terminal = new RecordingTerminal(60, 8);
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
    assert.ok(frame.includes("copy mode on"), frame);
    assert.ok(frame.includes("f2 or esc to exit"), frame);

    terminal.writes.length = 0;
    tui.setTextSelectionMode(false);
    await settleFrame(tui);
    assert.ok(!painted(terminal).includes("copy mode on"));
    tui.stop();
  });

  void it("advertises the way out over a fullscreen board too", async () => {
    const terminal = new RecordingTerminal(60, 8);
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
    assert.ok(frame.includes("copy mode on"), frame);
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
    assert.ok(frame.includes("copy · f2/esc"), frame);
    assert.ok(!frame.includes("copy mode on"));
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
    assert.ok(frame.includes("copy mode on · scroll or drag to select · f2/esc exit"), frame);
    tui.stop();
  });

  void it("repaints the live frame while copy mode is active", async () => {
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

    // A statusline tick must not freeze scrolling or selection feedback.
    ticker.tick();
    tui.requestRender();
    await settleFrame(tui);
    assert.ok(painted(terminal).includes("tick 1"), painted(terminal));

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
    assert.ok(painted(terminal).includes("copy mode on"));
    tui.stop();
  });

  void it("repaints on resume with copy mode still active", async () => {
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
    assert.ok(painted(terminal).includes("copy mode on"), painted(terminal));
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
    const terminal = new RecordingTerminal(60, 8);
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
