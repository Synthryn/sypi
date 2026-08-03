import assert from "node:assert";
import { describe, it } from "node:test";
import { Text } from "../src/components/text.ts";
import type { RenderContext } from "../src/pointer-regions.ts";
import { ViewportLayout } from "../src/components/viewport.ts";
import { TUI, type Component } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

// Regexes built at runtime: control-character escapes like \x1b in a regex
// literal trip eslint's no-control-regex, so the ESC byte comes from a string
// constant instead.
const ESC = "\u{1b}";
const ALT_ENTER = new RegExp(`${ESC}\\[\\?1049h`, "g");
const ALT_EXIT = new RegExp(`${ESC}\\[\\?1049l`, "g");
const ALT_ANY = new RegExp(`${ESC}\\[\\?1049[hl]`);

class Lines implements Component {
  readonly lines: string[];

  constructor(lines: string[]) {
    this.lines = lines;
  }
  render(): string[] {
    return this.lines;
  }
  invalidate(): void {}
}

class DynamicLines implements Component {
  lines: string[];
  constructor(lines: string[]) {
    this.lines = lines;
  }
  render(): string[] {
    return this.lines;
  }
  invalidate(): void {}
}

class TranscriptActions implements Component {
  readonly pointerPolicy = "full" as const;
  readonly activations: string[] = [];

  render(width: number, context?: RenderContext): string[] {
    for (let row = 0; row < 2; row += 1) {
      const id = row === 0 ? "old" : "current";
      context?.publish({
        id,
        column: 0,
        row,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => {
          if (intent.kind === "activate") this.activations.push(id);
        },
      });
    }
    return ["old action", "current action"];
  }

  invalidate(): void {}
}

class TallAction implements Component {
  readonly pointerPolicy = "full" as const;
  activated = false;

  render(width: number, context?: RenderContext): string[] {
    const lines = ["history one", "history two", "history three", "open settings"];
    context?.publish({
      id: "settings",
      column: 0,
      row: lines.length - 1,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activated = true;
      },
    });
    return lines;
  }

  invalidate(): void {}
}

class RecordingTerminal extends VirtualTerminal {
  readonly writes: string[] = [];
  supportsAlternate = true;
  override get supportsAlternateScreen(): boolean {
    return this.supportsAlternate;
  }
  override write(data: string): void {
    this.writes.push(data);
    super.write(data);
  }
}

void describe("ViewportLayout", () => {
  void it("keeps trailing controls at bottom while transcript grows", async () => {
    const terminal = new VirtualTerminal(20, 6);
    const layout = new ViewportLayout(
      new Lines(["context"]),
      new Lines(["old 1", "old 2", "old 3", "old 4", "old 5"]),
      new Lines(["compose", "footer"]),
    );
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(layout);
    tui.start();
    await terminal.waitForRender();
    const viewport = terminal.getViewport();
    assert.deepStrictEqual(viewport, ["context", "old 3", "old 4", "old 5", "compose", "footer"]);
    tui.stop();
  });

  void it("balances application alternate screen lifecycle", async () => {
    const terminal = new RecordingTerminal(20, 4);
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new Text("compose"));
    tui.start();
    await terminal.waitForRender();
    tui.stop();
    const writes = terminal.writes.join("");
    assert.strictEqual((writes.match(ALT_ENTER) ?? []).length, 1);
    assert.strictEqual((writes.match(ALT_EXIT) ?? []).length, 1);
  });

  void it("reallocates transcript rows after a resize without moving composer", async () => {
    const terminal = new VirtualTerminal(20, 6);
    const transcript = new DynamicLines(["one", "two", "three", "four", "five", "six"]);
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(
      new ViewportLayout(new Lines(["context"]), transcript, new Lines(["compose", "footer"])),
    );
    tui.start();
    await terminal.waitForRender();
    terminal.resize(20, 4);
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["context", "six", "compose", "footer"]);
    terminal.resize(20, 7);
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), [
      "context",
      "three",
      "four",
      "five",
      "six",
      "compose",
      "footer",
    ]);
    tui.stop();
  });

  void it("keeps clipped transcript pointer regions aligned after a resize", async () => {
    const terminal = new VirtualTerminal(20, 4);
    const transcript = new TranscriptActions();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(
      new ViewportLayout(new Lines(["context"]), transcript, new Lines(["compose", "footer"])),
    );
    tui.setFocus(transcript);
    tui.start();
    await terminal.waitForRender();
    terminal.sendInput("\x1b[<0;1;2M");
    assert.deepStrictEqual(transcript.activations, ["current"]);

    terminal.resize(20, 5);
    await terminal.waitForRender();
    terminal.sendInput("\x1b[<0;1;2M");
    terminal.sendInput("\x1b[<0;1;3M");
    assert.deepStrictEqual(transcript.activations, ["current", "old", "current"]);
    tui.stop();
  });

  void it("maps clipped application pointer regions into the visible viewport", async () => {
    const terminal = new VirtualTerminal(20, 2);
    const action = new TallAction();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(action);
    tui.setFocus(action);
    tui.start();
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["history three", "open settings"]);
    terminal.sendInput("\x1b[<0;1;2M");
    assert.strictEqual(action.activated, true);
    tui.stop();
  });

  void it("reuses application alternate buffer for fullscreen destinations", async () => {
    const terminal = new RecordingTerminal(20, 4);
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new Lines(["base"]));
    tui.start();
    await terminal.waitForRender();
    const handle = tui.showOverlay(new Lines(["board"]), { fullscreen: true });
    await terminal.waitForRender();
    handle.hide();
    await terminal.waitForRender();
    assert.strictEqual((terminal.writes.join("").match(ALT_ENTER) ?? []).length, 1);
    tui.stop();
  });

  void it("renders in place when alternate screen is unavailable", async () => {
    const terminal = new RecordingTerminal(20, 4);
    terminal.supportsAlternate = false;
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new Text("compose"));
    tui.start();
    await terminal.waitForRender();
    tui.stop();
    assert.doesNotMatch(terminal.writes.join(""), ALT_ANY);
  });
});
