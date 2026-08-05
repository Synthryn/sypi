import assert from "node:assert";
import { describe, it } from "node:test";
import type { AutocompleteProvider } from "../src/autocomplete.ts";
import { Editor } from "../src/components/editor.ts";
import { SelectList, type SelectItem } from "../src/components/select-list.ts";
import { Text } from "../src/components/text.ts";
import type { PointerIntent, RenderContext } from "../src/pointer-regions.ts";
import type { Terminal } from "../src/terminal.ts";
import { Container, type Component, TUI } from "../src/tui.ts";
import { defaultEditorTheme, defaultSelectListTheme } from "./test-themes.ts";

const POINTER_TRACKING_OFF = "\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l";
const POINTER_TRACKING_CLICK = "\x1b[?1003l\x1b[?1002l\x1b[?1000h\x1b[?1006h";
const POINTER_TRACKING_FULL = "\x1b[?1000l\x1b[?1002l\x1b[?1003h\x1b[?1006h";
const POINTER_TRACKING_DRAG = "\x1b[?1003l\x1b[?1002h\x1b[?1000h\x1b[?1006h";

class RecordingTerminal implements Terminal {
  columns: number;
  rows: number;
  readonly kittyProtocolActive = false;
  readonly writes: string[] = [];
  private input: ((data: string) => void) | undefined;
  private resizeHandler: (() => void) | undefined;

  constructor(columns = 20, rows = 12) {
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

class CenteredPicker extends Container {
  readonly list: SelectList;

  constructor(items: SelectItem[]) {
    super();
    this.list = new SelectList(items, 5, defaultSelectListTheme);
    this.addChild(this.list);
  }

  handleInput(data: string): void {
    this.list.handleInput(data);
  }
}

class TranscriptAction implements Component {
  readonly activations: string[] = [];

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "transcript-open",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations.push("open");
      },
    });
    return ["open action"];
  }

  invalidate(): void {}
}

class OverlayCover implements Component {
  render(): string[] {
    return ["cover"];
  }

  invalidate(): void {}
}

class OversizedOverlayAction implements Component {
  readonly activations: string[] = [];

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "oversized-overlay-action",
      column: 0,
      row: 0,
      width: width + 1,
      height: 2,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations.push("overlay");
      },
    });
    return ["overlay"];
  }

  invalidate(): void {}
}

class PassiveInteractiveOverlay implements Component {
  readonly intents: PointerIntent[] = [];
  private readonly supportsDrag: boolean;

  constructor(supportsDrag = false) {
    this.supportsDrag = supportsDrag;
  }

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "passive-interactive-overlay",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      supportsDrag: this.supportsDrag,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["passive overlay"];
  }

  invalidate(): void {}
}

class FocusTransferAction implements Component {
  readonly intents: PointerIntent[] = [];
  private readonly transferFocus: () => void;

  constructor(transferFocus: () => void) {
    this.transferFocus = transferFocus;
  }

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "focus-transfer-action",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      supportsDrag: true,
      handlePointer: (intent) => {
        this.intents.push(intent);
        if (intent.kind === "activate") this.transferFocus();
      },
    });
    return ["open settings"];
  }

  invalidate(): void {}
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
    return ["selectable one", "selectable two"];
  }

  invalidate(): void {}
}

class FocusTransferTarget implements Component {
  readonly inputLayer = {
    pointerPolicy: "full" as const,
    handleInput: (): void => {},
  };

  render(): string[] {
    return [];
  }

  invalidate(): void {}
}

async function settleFrame(): Promise<void> {
  await new Promise<void>((resolve) => process.nextTick(resolve));
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
}

function createList(onSelect: (value: string) => void): SelectList {
  const list = new SelectList(
    [
      { value: "first", label: "first" },
      { value: "second", label: "second" },
      { value: "disabled", label: "disabled", disabled: true },
    ],
    3,
    defaultSelectListTheme,
  );
  list.onSelect = (item) => onSelect(item.value);
  return list;
}

void describe("TUI rendered pointer regions", () => {
  void it("uses list keyboard, hover, wheel, activate, dismiss, and disabled paths identically at 20 columns", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const selected: string[] = [];
    let cancels = 0;
    const list = createList((value) => selected.push(value));
    list.onCancel = () => {
      cancels += 1;
    };
    tui.addChild(list);
    tui.setFocus(list);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[B");
    terminal.sendInput("\r");
    terminal.sendInput("\x1b[<32;1;3M");
    terminal.sendInput("\x1b[<64;1;3M");
    terminal.sendInput("\x1b[<0;1;2M");
    terminal.sendInput("\x1b[<0;1;3M");
    terminal.sendInput("\x1b[<2;1;1M");

    assert.deepStrictEqual(selected, ["second", "second"]);
    assert.strictEqual(cancels, 1);
    tui.stop();
  });

  void it("keeps full-surface pointer input out of raw keyboard listeners", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const selected: string[] = [];
    const listenerInput: string[] = [];
    const list = createList((value) => selected.push(value));
    tui.addChild(list);
    tui.setFocus(list);
    tui.addInputListener((data) => {
      listenerInput.push(data);
      return { consume: true };
    });
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;2M");
    terminal.sendInput("x");

    assert.deepStrictEqual(selected, ["second"]);
    assert.deepStrictEqual(listenerInput, ["x"]);
    tui.stop();
  });

  void it("keeps pre-resize and covered frame regions inert until the next frame republishes them", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const selected: string[] = [];
    const list = createList((value) => selected.push(value));
    tui.addChild(list);
    tui.setFocus(list);
    tui.start();
    await settleFrame();

    terminal.resize(21, 12);
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(selected, []);
    await settleFrame();
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(selected, ["first"]);

    const cover = tui.showOverlay(new Text("cover", 0, 0), {
      col: 0,
      row: 0,
      width: 20,
      nonCapturing: true,
    });
    await settleFrame();
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(selected, ["first"]);
    cover.hide();
    await settleFrame();
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(selected, ["first", "first"]);
    tui.stop();
  });

  void it("routes transcript actions while editor keeps keyboard focus", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const transcript = new TranscriptAction();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("x");

    assert.deepStrictEqual(transcript.activations, ["open"]);
    assert.strictEqual(editor.getText(), "x");
    tui.stop();
  });

  void it("lets a passive overlay request hover and wheel while editor retains keyboard focus", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    const overlay = new PassiveInteractiveOverlay();
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    const handle = tui.showOverlay(overlay, {
      col: 0,
      row: 0,
      width: 20,
      nonCapturing: true,
      pointerPolicy: "full",
    });
    await settleFrame();
    assert.ok(terminal.writes.includes(POINTER_TRACKING_FULL));
    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<64;1;1M");
    terminal.sendInput("x");

    assert.deepStrictEqual(overlay.intents, [
      { kind: "hover", column: 0, row: 0 },
      { kind: "scroll", column: 0, row: 0, delta: -1 },
    ]);
    assert.strictEqual(editor.getText(), "x");
    handle.hide();
    await settleFrame();
    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));
    tui.stop();
  });

  void it("captures a drag for a fullscreen overlay at 20 columns", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    const overlay = new PassiveInteractiveOverlay(true);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    const handle = tui.showOverlay(overlay, { fullscreen: true, pointerPolicy: "full" });
    await settleFrame();
    // A one-line fullscreen board is vertically centered in the 8-row
    // terminal (row 4 in 1-indexed coordinates).
    terminal.sendInput("\x1b[<0;1;4M");
    terminal.sendInput("\x1b[<32;20;8M");
    terminal.sendInput("\x1b[<0;20;8m");

    assert.deepStrictEqual(overlay.intents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "drag", phase: "move", column: 19, row: 4 },
      { kind: "drag", phase: "end", column: 19, row: 4 },
    ]);
    handle.hide();
    tui.stop();
  });

  void it("clears a palette drag when activation transfers focus before release at 20 columns", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const settings = new FocusTransferTarget();
    const palette = new FocusTransferAction(() => tui.setFocus(settings));
    tui.addChild(settings);
    tui.addChild(palette);
    tui.setFocus(palette);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    tui.setFocus(palette);
    terminal.sendInput("\x1b[<32;2;1M");

    assert.deepStrictEqual(palette.intents, [{ kind: "activate", column: 0, row: 0 }]);
    tui.stop();
  });

  void it("cancels an active drag when the terminal resizes", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const overlay = new PassiveInteractiveOverlay(true);
    tui.addChild(new Text("base"));
    tui.start();
    const handle = tui.showOverlay(overlay, { fullscreen: true, pointerPolicy: "full" });
    await settleFrame();
    // Centered fullscreen board sits at row 4 (1-indexed) in an 8-row terminal.
    terminal.sendInput("\x1b[<0;1;4M");
    terminal.resize(21, 8);
    terminal.sendInput("\x1b[<32;20;8M");
    await settleFrame();

    assert.deepStrictEqual(overlay.intents, [{ kind: "activate", column: 0, row: 0 }]);
    handle.hide();
    tui.stop();
  });

  void it("releases drag capture for terminal shift-click selection without routing it", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const overlay = new PassiveInteractiveOverlay(true);
    tui.addChild(new Text("base"));
    tui.start();
    const handle = tui.showOverlay(overlay, { fullscreen: true, pointerPolicy: "full" });
    await settleFrame();
    // Centered fullscreen board sits at row 4 (1-indexed) in an 8-row terminal.
    terminal.sendInput("\x1b[<0;1;4M");
    terminal.sendInput("\x1b[<4;20;4m");
    terminal.sendInput("\x1b[<32;20;4M");

    assert.deepStrictEqual(overlay.intents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "hover", column: 19, row: 0 },
    ]);
    handle.hide();
    tui.stop();
  });

  void it("upgrades click-only tracking while a selectable surface drag is captured and restores it on release", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const surface = new SelectableSurface();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(surface);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.ok(terminal.writes.includes(POINTER_TRACKING_DRAG));
    terminal.sendInput("\x1b[<32;1;2M");
    terminal.sendInput("\x1b[<0;1;2m");
    await settleFrame();

    assert.deepStrictEqual(surface.intents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "drag", phase: "move", column: 0, row: 1 },
      { kind: "drag", phase: "end", column: 0, row: 1 },
    ]);
    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    tui.stop();
  });

  void it("keeps drag intents away from regions that do not opt into drag support", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const overlay = new PassiveInteractiveOverlay();
    tui.addChild(new Text("base"));
    tui.start();
    const handle = tui.showOverlay(overlay, { fullscreen: true, pointerPolicy: "full" });
    await settleFrame();
    // Centered fullscreen board sits at row 4 (1-indexed) in an 8-row terminal.
    terminal.sendInput("\x1b[<0;1;4M");
    terminal.sendInput("\x1b[<32;2;4M");
    terminal.sendInput("\x1b[<0;2;4m");

    assert.deepStrictEqual(overlay.intents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "hover", column: 1, row: 0 },
    ]);
    handle.hide();
    tui.stop();
  });

  void it("keeps wheel and click routed to reachable regions without a focus owner", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const surface = new SelectableSurface();
    tui.addChild(surface);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<64;1;1M");

    assert.deepStrictEqual(surface.intents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "scroll", column: 0, row: 0, delta: -1 },
    ]);
    tui.stop();
  });

  void it("restores native selection while a noncapturing overlay covers every transcript action", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const transcript = new TranscriptAction();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    const cover = tui.showOverlay(new OverlayCover(), {
      col: 0,
      row: 0,
      width: 20,
      nonCapturing: true,
    });
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(transcript.activations, []);

    cover.hide();
    await settleFrame();
    assert.strictEqual(
      terminal.writes.filter((write) => write === POINTER_TRACKING_CLICK).length,
      2,
    );
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(transcript.activations, ["open"]);
    tui.stop();
  });

  void it("does not let a clipped overlay capture clicks outside its visible cells", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const transcript = new TranscriptAction();
    const editor = new Editor(tui, defaultEditorTheme);
    const overlay = new OversizedOverlayAction();
    tui.addChild(new Text("header"));
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    tui.showOverlay(overlay, { col: 0, row: 0, width: 20, nonCapturing: true });
    await settleFrame();
    terminal.sendInput("\x1b[<0;1;4M");

    assert.deepStrictEqual(overlay.activations, []);
    assert.deepStrictEqual(transcript.activations, ["open"]);
    tui.stop();
  });

  void it("releases root action regions and detached focus before a replacement frame", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const transcript = new TranscriptAction();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    tui.removeChild(transcript);
    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(transcript.activations, []);

    tui.removeChild(editor);
    terminal.sendInput("x");
    assert.strictEqual(editor.getText(), "");
    tui.stop();
  });

  void it("uses click-only tracking for centered pickers and restores terminal tracking exactly once", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const selected: string[] = [];
    const picker = new CenteredPicker([{ value: "first", label: "first" }]);
    picker.list.onSelect = (item) => selected.push(item.value);
    tui.showOverlay(picker);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<64;1;6M");
    terminal.sendInput("\x1b[<0;1;6M");
    assert.deepStrictEqual(selected, ["first"]);
    tui.stop();
    tui.stop();
    assert.strictEqual(terminal.writes.filter((write) => write === POINTER_TRACKING_OFF).length, 1);
  });

  void it("routes slash-palette activation through published editor regions", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const editor = new Editor(tui, defaultEditorTheme);
    const submitted: string[] = [];
    const provider: AutocompleteProvider = {
      getSuggestions: async () => ({
        items: [
          {
            value: "help",
            label: "help",
            candidate: {
              kind: "command",
              id: "test:help",
              displayLabel: "help",
              invocationText: "help",
              source: "test",
            },
          },
        ],
        prefix: "/",
      }),
      applyCompletion: (lines, line, column, item) => {
        const next = [...lines];
        next[line] = item.value;
        return { lines: next, cursorLine: line, cursorCol: column };
      },
    };
    editor.onSubmit = (value) => submitted.push(value);
    editor.setAutocompleteProvider(provider);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    terminal.sendInput("/");
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_FULL));
    terminal.sendInput("\x1b[<0;1;4M");
    assert.deepStrictEqual(submitted, ["/help"]);
    tui.stop();
  });
});
