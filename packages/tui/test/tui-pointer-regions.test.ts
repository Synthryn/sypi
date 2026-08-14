import assert from "node:assert";
import { describe, it } from "node:test";
import type { AutocompleteProvider } from "../src/autocomplete.ts";
import type { CancelClaim } from "../src/cancel-resolver.ts";
import { Editor } from "../src/components/editor.ts";
import { SelectList, type SelectItem } from "../src/components/select-list.ts";
import { Text } from "../src/components/text.ts";
import type { PointerIntent, RenderContext } from "../src/pointer-regions.ts";
import {
  Container,
  POINTER_TRACKING_CLICK,
  POINTER_TRACKING_FULL,
  POINTER_TRACKING_OFF,
  type Component,
  TUI,
} from "../src/tui.ts";
import { RecordingTerminal } from "./recording-terminal.ts";
import { defaultEditorTheme, defaultSelectListTheme } from "./test-themes.ts";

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

class FullPointerCenteredPicker extends CenteredPicker {
  readonly pointerPolicy = "full" as const;
}

class KeyboardOnlyFullscreenPicker extends CenteredPicker {
  readonly pointerPolicy = "none" as const;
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
  readonly inputLayer = {
    pointerPolicy: "click-only" as const,
    handleInput: (): void => {},
  };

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
      supportsDrag: true,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["selectable one", "selectable two"];
  }

  invalidate(): void {}
}

class LayeredTranscriptSurface implements Component {
  readonly actionIntents: PointerIntent[] = [];
  readonly transcriptIntents: PointerIntent[] = [];
  readonly pointerPolicy = "full" as const;

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "tool-action",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => this.actionIntents.push(intent),
    });
    // Published last so the transcript remains visually frontmost. Event-kind
    // filtering still lets the local action receive a left click.
    context?.publish({
      id: "transcript-surface",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 2,
      wheelOnly: true,
      supportsDrag: true,
      handlePointer: (intent) => this.transcriptIntents.push(intent),
    });
    return ["tool action", "transcript only"];
  }

  invalidate(): void {}
}

class PassiveClickAction implements Component {
  readonly intents: PointerIntent[] = [];

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "passive-click-action",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      clickOnly: true,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["click action"];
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

class RekeyedHoverSurface implements Component {
  readonly hoveredGenerations: number[] = [];
  readonly inputLayer = {
    pointerPolicy: "full" as const,
    handleInput: (): void => {},
  };
  private generation = 0;

  render(width: number, context?: RenderContext): string[] {
    const generation = this.generation;
    context?.publish({
      id: "stable-hover-row",
      captureKey: `hover-generation-${generation}`,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind !== "hover") return;
        this.hoveredGenerations.push(generation);
        this.generation += 1;
      },
    });
    return [`hover ${generation}`];
  }

  invalidate(): void {}
}

class DismissibleOverlay implements Component {
  cancels = 0;
  readonly cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => true,
    settle: () => {
      this.cancels += 1;
    },
  };

  render(): string[] {
    return ["modal"];
  }

  invalidate(): void {}
}

class RepeatingDragSurface implements Component {
  readonly intents: PointerIntent[] = [];
  readonly inputLayer = {
    pointerPolicy: "full" as const,
    handleInput: (): void => {},
  };

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "repeating-drag",
      captureKey: "repeating-drag",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      supportsDrag: true,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["drag here", "hold here"];
  }

  invalidate(): void {}
}

class ResizableOverlayAction implements Component {
  activations = 0;
  readonly inputLayer = {
    pointerPolicy: "full" as const,
    handleInput: (): void => {},
  };

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "resizable-overlay-action",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      activateOnRelease: true,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations += 1;
      },
    });
    return ["resize action"];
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
    terminal.sendInput("\x1b[<0;1;2m");
    terminal.sendInput("\x1b[<0;1;3M");
    terminal.sendInput("\x1b[<0;1;3m");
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
    terminal.sendInput("\x1b[<0;1;2m");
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
    terminal.sendInput("\x1b[<0;1;1m");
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
    terminal.sendInput("\x1b[<0;1;1m");
    assert.deepStrictEqual(selected, ["first", "first"]);
    tui.stop();
  });

  void it("cancels a pending click when resize replaces its frame geometry", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const action = new PassiveClickAction();
    tui.addChild(action);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.resize(21, 8);
    await settleFrame();
    terminal.sendInput("\x1b[<0;1;1m");

    assert.deepStrictEqual(action.intents, []);
    tui.stop();
  });

  void it("keeps the mouse released for native selection while the editor holds keyboard focus", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const transcript = new TranscriptAction();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    // A reachable background region must not arm click tracking while the
    // idle editor holds focus: native terminal selection stays available.
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_CLICK));
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_FULL));
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("x");

    assert.deepStrictEqual(transcript.activations, []);
    assert.strictEqual(editor.getText(), "x");

    // A pointer-capable owner arms click tracking; handing focus back to the
    // editor releases the mouse for native selection again.
    const surface = new SelectableSurface();
    tui.addChild(surface);
    tui.setFocus(surface);
    await settleFrame();
    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    tui.setFocus(editor);
    await settleFrame();
    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));
    tui.stop();
  });

  void it("routes local clicks through a frontmost transcript wheel and selection surface", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const transcript = new LayeredTranscriptSurface();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<64;1;1M");
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    terminal.sendInput("\x1b[<0;1;2M");
    terminal.sendInput("\x1b[<0;1;2m");
    terminal.sendInput("x");

    assert.deepStrictEqual(transcript.actionIntents, [{ kind: "activate", column: 0, row: 0 }]);
    assert.deepStrictEqual(transcript.transcriptIntents, [
      { kind: "scroll", column: 0, row: 0, delta: -1 },
      { kind: "activate", column: 0, row: 1 },
      { kind: "drag", phase: "end", column: 0, row: 1 },
    ]);
    assert.strictEqual(editor.getText(), "x");

    tui.setFocus(transcript);
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    assert.deepStrictEqual(transcript.actionIntents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "activate", column: 0, row: 0 },
    ]);
    tui.stop();
  });

  void it("lets an explicit passive click region coexist with a keyboard-only owner", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const action = new PassiveClickAction();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(action);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    terminal.sendInput("\x1b[<4;1;1M");
    terminal.sendInput("\x1b[<64;1;1M");
    terminal.sendInput("x");

    assert.deepStrictEqual(action.intents, [{ kind: "activate", column: 0, row: 0 }]);
    assert.strictEqual(editor.getText(), "x");
    tui.stop();
  });

  void it("keeps passive chrome inert while copy mode owns the pointer", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const action = new PassiveClickAction();
    tui.addChild(action);
    tui.start();
    await settleFrame();

    tui.setTextSelectionMode(true);
    await settleFrame();
    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");

    assert.deepStrictEqual(action.intents, []);
    tui.stop();
  });

  void it("drops a passive click when release lands outside the captured region", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const action = new PassiveClickAction();
    tui.addChild(action);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;2m");
    assert.deepStrictEqual(action.intents, []);
    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    assert.deepStrictEqual(action.intents, [{ kind: "activate", column: 0, row: 0 }]);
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
    await settleFrame();
    terminal.sendInput("\x1b[<32;2;1M");
    terminal.sendInput("\x1b[<64;1;1M");
    terminal.sendInput("x");
    terminal.sendInput("\x1b[<32;3;1M");
    terminal.sendInput("\x1b[<0;4;1M");
    terminal.sendInput("\x1b[<32;5;1M");

    assert.deepStrictEqual(overlay.intents, [
      { kind: "hover", column: 0, row: 0 },
      { kind: "hover", column: 1, row: 0 },
      { kind: "scroll", column: 0, row: 0, delta: -1 },
      { kind: "hover", column: 2, row: 0 },
      { kind: "activate", column: 3, row: 0 },
      { kind: "hover", column: 4, row: 0 },
    ]);
    assert.strictEqual(editor.getText(), "x");
    handle.hide();
    await settleFrame();
    assert.ok(terminal.writes.includes(POINTER_TRACKING_OFF));
    tui.stop();
  });

  void it("replays hover when a painted row keeps its rectangle but changes target identity", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const surface = new RekeyedHoverSurface();
    tui.addChild(surface);
    tui.setFocus(surface);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<32;1;1M");
    await settleFrame();
    terminal.sendInput("\x1b[<32;1;1M");

    assert.deepStrictEqual(surface.hoveredGenerations, [0, 1]);
    tui.stop();
  });

  void it("settles a modal outside click on matching release, not press or drag-in", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const overlay = new DismissibleOverlay();
    tui.addChild(new Text("base"));
    tui.showOverlay(overlay, { col: 5, row: 2, width: 10 });
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;1M");
    assert.strictEqual(overlay.cancels, 0);
    terminal.sendInput("\x1b[<0;6;3m");
    assert.strictEqual(overlay.cancels, 0);

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    assert.strictEqual(overlay.cancels, 1);
    tui.stop();
  });

  void it("repeats an edge drag until release so scroll owners can autoscroll", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const surface = new RepeatingDragSurface();
    tui.addChild(surface);
    tui.setFocus(surface);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<32;1;2M");
    await new Promise<void>((resolve) => setTimeout(resolve, 180));
    const repeatedMoves = surface.intents.filter(
      (intent) => intent.kind === "drag" && intent.phase === "move",
    ).length;
    assert.ok(repeatedMoves >= 2, `expected repeated drag moves, received ${repeatedMoves}`);

    terminal.sendInput("\x1b[<0;1;2m");
    const settledCount = surface.intents.length;
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    assert.strictEqual(surface.intents.length, settledCount);
    tui.stop();
  });

  void it("keeps a margin-constrained overlay clickable after a smaller resize", async () => {
    const terminal = new RecordingTerminal(20, 12);
    const tui = new TUI(terminal);
    const overlay = new ResizableOverlayAction();
    tui.addChild(new Text("base"));
    tui.showOverlay(overlay, { margin: 5, width: 5, pointerPolicy: "full" });
    tui.start();
    await settleFrame();

    terminal.resize(4, 3);
    await settleFrame();
    terminal.sendInput("\x1b[<0;4;2M");
    terminal.sendInput("\x1b[<0;4;2m");

    assert.strictEqual(overlay.activations, 1);
    tui.stop();
  });

  void it("routes only the pointer intents each specialized region declares", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const surface = new LayeredTranscriptSurface();
    tui.addChild(surface);
    tui.setFocus(surface);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<64;1;1M");
    assert.deepStrictEqual(surface.actionIntents, []);
    assert.deepStrictEqual(surface.transcriptIntents, [
      { kind: "scroll", column: 0, row: 0, delta: -1 },
    ]);

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");
    assert.deepStrictEqual(surface.actionIntents, [{ kind: "activate", column: 0, row: 0 }]);
    terminal.sendInput("\x1b[<0;1;2M");
    assert.deepStrictEqual(surface.transcriptIntents, [
      { kind: "scroll", column: 0, row: 0, delta: -1 },
    ]);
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

  void it("suspends an active drag while resized geometry is stale", async () => {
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
    tui.addChild(surface);
    tui.setFocus(surface);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.strictEqual(terminal.writes.at(-1), POINTER_TRACKING_FULL);
    terminal.sendInput("\x1b[<32;1;2M");
    terminal.sendInput("\x1b[<0;1;2m");

    assert.deepStrictEqual(surface.intents, [
      { kind: "activate", column: 0, row: 0 },
      { kind: "drag", phase: "move", column: 0, row: 1 },
      { kind: "drag", phase: "end", column: 0, row: 1 },
    ]);
    assert.strictEqual(terminal.writes.at(-1), POINTER_TRACKING_CLICK);
    tui.stop();
  });

  void it("restores click tracking when shift-release cancels a captured drag", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const surface = new SelectableSurface();
    tui.addChild(surface);
    tui.setFocus(surface);
    tui.start();
    await settleFrame();

    terminal.sendInput("\x1b[<0;1;1M");
    assert.strictEqual(terminal.writes.at(-1), POINTER_TRACKING_FULL);
    terminal.sendInput("\x1b[<4;1;1m");
    assert.strictEqual(terminal.writes.at(-1), POINTER_TRACKING_CLICK);
    terminal.sendInput("\x1b[<32;1;2M");

    assert.deepStrictEqual(surface.intents, [{ kind: "activate", column: 0, row: 0 }]);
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

  void it("keeps the mouse released for native selection while a noncapturing overlay covers every transcript action", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const transcript = new TranscriptAction();
    const editor = new Editor(tui, defaultEditorTheme);
    tui.addChild(transcript);
    tui.addChild(editor);
    tui.setFocus(editor);
    tui.start();
    await settleFrame();

    // The idle editor never arms tracking, with or without the cover, so a
    // click cannot reach the transcript through a region or an overlay.
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_CLICK));
    const cover = tui.showOverlay(new OverlayCover(), {
      col: 0,
      row: 0,
      width: 20,
      nonCapturing: true,
    });
    await settleFrame();

    assert.ok(!terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(transcript.activations, []);

    cover.hide();
    await settleFrame();
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<0;1;1M");
    assert.deepStrictEqual(transcript.activations, []);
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

    tui.showOverlay(overlay, {
      col: 0,
      row: 0,
      width: 20,
      nonCapturing: true,
      pointerPolicy: "full",
    });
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

    // The idle editor never arms tracking, so a detached region cannot route
    // clicks even before the replacement frame republishes.
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_CLICK));
    tui.removeChild(transcript);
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
    terminal.sendInput("\x1b[<0;1;6m");
    assert.deepStrictEqual(selected, ["first"]);
    tui.stop();
    tui.stop();
    assert.strictEqual(terminal.writes.filter((write) => write === POINTER_TRACKING_OFF).length, 1);
  });

  void it("honors an explicit full-pointer request from a centered picker", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const picker = new FullPointerCenteredPicker([{ value: "first", label: "first" }]);
    tui.showOverlay(picker);
    tui.start();
    await settleFrame();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_FULL));
    tui.stop();
  });

  void it("honors an explicit keyboard-only request before the fullscreen fallback", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const picker = new KeyboardOnlyFullscreenPicker([{ value: "first", label: "first" }]);
    tui.showOverlay(picker, { fullscreen: true });
    tui.start();
    await settleFrame();

    assert.ok(!terminal.writes.includes(POINTER_TRACKING_FULL));
    tui.stop();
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
    // The palette floats as a centered board above the editor instead of
    // growing its layout: the item row lands at terminal row 6 (0-based).
    terminal.sendInput("\x1b[<0;5;7M");
    terminal.sendInput("\x1b[<0;5;7m");
    assert.deepStrictEqual(submitted, ["/help"]);
    tui.stop();
  });
});
