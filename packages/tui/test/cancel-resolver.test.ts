import assert from "node:assert";
import { describe, it } from "node:test";
import type { AutocompleteProvider } from "../src/autocomplete.ts";
import { type CancelClaim, CancelResolver } from "../src/cancel-resolver.ts";
import { Editor, type EditorTheme } from "../src/components/editor.ts";
import type { TuiInputEvent, TuiInputLayer } from "../src/input-authority.ts";
import { matchesKey } from "../src/keys.ts";
import type { RenderContext } from "../src/pointer-regions.ts";
import { type Component, Container, type Focusable, TUI } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

const editorTheme: EditorTheme = {
  borderColor: (text) => text,
  selectList: {
    selectedPrefix: (text) => text,
    selectedText: (text) => text,
    description: (text) => text,
    scrollInfo: (text) => text,
    noMatch: (text) => text,
  },
};

class CancelLayer implements Component, Focusable {
  focused = false;
  readonly inputs: TuiInputEvent[] = [];
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;

  constructor(cancel: () => void) {
    this.inputLayer = {
      pointerPolicy: "full",
      handleInput: (event) => this.inputs.push(event),
    };
    this.cancelClaim = {
      rung: "focused-layer",
      isActive: () => true,
      settle: cancel,
    };
  }

  render(_width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "cancel",
      column: 0,
      row: 0,
      width: 8,
      height: 1,
      handlePointer: () => {},
    });
    return ["dialog"];
  }

  invalidate(): void {}
}

class RecordingEditor implements Component, Focusable {
  focused = false;
  readonly inputs: string[] = [];

  handleInput(data: string): void {
    this.inputs.push(data);
  }

  render(): string[] {
    return ["editor"];
  }

  invalidate(): void {}
}

async function settleFrame(tui: TUI, terminal: VirtualTerminal): Promise<void> {
  tui.requestRender(true);
  await Promise.resolve();
  await terminal.waitForRender();
}

void describe("CancelResolver", () => {
  void it("settles one newest active claim on the highest active rung", () => {
    const resolver = new CancelResolver();
    const settled: string[] = [];
    resolver.register({
      rung: "live-operation",
      isActive: () => true,
      settle: () => settled.push("live"),
    });
    resolver.register({
      rung: "request",
      isActive: () => true,
      settle: () => settled.push("old request"),
    });
    const unregister = resolver.register({
      rung: "request",
      isActive: () => true,
      settle: () => settled.push("new request"),
    });

    assert.deepStrictEqual(resolver.resolve({ kind: "keyboard", data: "\x1b" }), {
      status: "settled",
      rung: "request",
    });
    unregister();
    unregister();
    resolver.resolve({ kind: "keyboard", data: "\x1b" });
    assert.deepStrictEqual(settled, ["new request", "old request"]);
  });

  void it("coordinates completion, overlay, live work, focus restore, pointer dismiss, and text", async () => {
    const terminal = new VirtualTerminal(20, 12);
    const tui = new TUI(terminal);
    const base = new Container();
    const editor = new Editor(tui, editorTheme);
    const replacement = new RecordingEditor();
    let providerSignal: AbortSignal | undefined;
    let finishProvider: (() => void) | undefined;
    const provider: AutocompleteProvider = {
      getSuggestions: async (_lines, _line, _column, options) => {
        providerSignal = options?.signal;
        await new Promise<void>((resolve) => {
          finishProvider = resolve;
        });
        return { items: [{ value: "help", label: "help" }], prefix: "/" };
      },
      applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
    };
    editor.setAutocompleteProvider(provider);
    base.addChild(editor);
    tui.addChild(base);
    tui.setFocus(editor);
    tui.setCancelKeyMatcher(
      (data) =>
        matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || data === "interrupt-remap",
    );
    let live = true;
    let liveCancels = 0;
    let shell = true;
    let shellCancels = 0;
    let now = 0;
    let previousEscape = -1_000;
    let navigationGestures = 0;
    let navigations = 0;
    tui.registerCancelClaim({
      rung: "live-operation",
      isActive: () => live,
      settle: () => {
        live = false;
        liveCancels += 1;
      },
    });
    tui.registerCancelClaim({
      rung: "shell-mode",
      isActive: () => shell,
      settle: () => {
        shell = false;
        shellCancels += 1;
      },
    });
    tui.registerCancelClaim({
      rung: "navigation",
      isActive: () => true,
      settle: () => {
        navigationGestures += 1;
        if (now - previousEscape < 500) navigations += 1;
        previousEscape = now;
      },
    });
    tui.start();
    try {
      terminal.sendInput("/");
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(providerSignal);

      let dialogCancels = 0;
      let pickerState = "changed";
      const passive = new RecordingEditor();
      tui.showOverlay(passive, { nonCapturing: true });
      let dialogHandle: ReturnType<typeof tui.showOverlay> | undefined;
      const dialog = new CancelLayer(() => {
        dialogCancels += 1;
        pickerState = "captured";
        dialogHandle?.hide();
      });
      dialogHandle = tui.showOverlay(dialog);

      terminal.sendInput("\x1b");
      assert.strictEqual(providerSignal.aborted, true);
      assert.strictEqual(editor.getText(), "/");
      assert.strictEqual(dialogCancels, 0);
      assert.strictEqual(liveCancels, 0);

      base.clear();
      base.addChild(replacement);
      tui.setFocus(replacement);
      terminal.sendInput("\x1b[27u");
      assert.strictEqual(dialogCancels, 1);
      assert.strictEqual(pickerState, "captured");
      assert.strictEqual(replacement.focused, true);

      terminal.sendInput("interrupt-remap");
      assert.strictEqual(liveCancels, 1);
      assert.deepStrictEqual(replacement.inputs, []);
      terminal.sendInput("\x03");
      assert.strictEqual(shellCancels, 1);
      now = 1_000;
      terminal.sendInput("\x1b");
      now = 1_100;
      terminal.sendInput("\x1b");
      assert.strictEqual(navigationGestures, 2);
      assert.strictEqual(navigations, 1);
      terminal.sendInput("text");
      assert.deepStrictEqual(replacement.inputs, ["text"]);

      let pointerCancels = 0;
      let pointerHandle: ReturnType<typeof tui.showOverlay> | undefined;
      const pointerDialog = new CancelLayer(() => {
        pointerCancels += 1;
        pointerHandle?.hide();
      });
      pointerHandle = tui.showOverlay(pointerDialog, { row: 0, col: 0, width: 8 });
      await settleFrame(tui, terminal);
      terminal.sendInput("\x1b[<2;1;1M");
      assert.strictEqual(pointerCancels, 1);
      assert.strictEqual(replacement.focused, true);
      assert.deepStrictEqual(pointerDialog.inputs, []);

      finishProvider?.();
      await Promise.resolve();
      assert.strictEqual(editor.isShowingAutocomplete(), false);
    } finally {
      tui.dispose();
    }
  });
});
