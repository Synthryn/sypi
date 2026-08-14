import assert from "node:assert";
import { describe, it } from "node:test";
import { Text } from "../src/components/text.ts";
import type { RenderContext } from "../src/pointer-regions.ts";
import { ViewportLayout } from "../src/components/viewport.ts";
import { POINTER_TRACKING_CLICK, POINTER_TRACKING_FULL, TUI, type Component } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

// Regex literals built at runtime: control-character escapes like \x1b in a
// regex literal trip eslint's no-control-regex, so the ESC byte comes from a
// string constant instead.
const ESC = "\u{1b}";
const ALTERNATE_SCREEN_ENTER = new RegExp(`${ESC}\\[\\?1049h`, "g");
const ALTERNATE_SCREEN_EXIT = new RegExp(`${ESC}\\[\\?1049l`, "g");
const ALTERNATE_SCREEN_ANY = new RegExp(`${ESC}\\[\\?1049[hl]`);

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

class ScrollableTranscript implements Component {
  offset = 0;

  render(width: number, context?: RenderContext): string[] {
    const lines = ["one", "two", "three", "four", "five", "six", "seven"];
    context?.publish({
      id: "scroll-zone",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: lines.length,
      handlePointer: (intent) => {
        if (intent.kind === "scroll") this.offset = Math.max(0, this.offset + intent.delta);
      },
    });
    return lines;
  }

  get scrollOffset(): number {
    return this.offset;
  }

  setScrollOffset(offset: number): void {
    this.offset = Math.max(0, Math.floor(offset));
  }

  invalidate(): void {}
}

class WheelScrollableElastic implements Component {
  offset = 0;
  wheelNotches = 0;
  hasContentChecks = 0;
  readonly lines = ["one", "two", "three", "four", "five", "six", "seven"];

  render(): string[] {
    return this.lines;
  }

  hasContent(): boolean {
    this.hasContentChecks += 1;
    return true;
  }

  get scrollOffset(): number {
    return this.offset;
  }

  setScrollOffset(offset: number): void {
    this.offset = Math.max(0, Math.floor(offset));
  }

  scrollBy(delta: -1 | 1): void {
    this.wheelNotches += 1;
    this.offset = Math.max(0, this.offset + delta);
  }

  invalidate(): void {}
}

class VirtualizedElastic implements Component {
  renderCalls = 0;
  viewportCalls = 0;

  render(): string[] {
    this.renderCalls += 1;
    return ["full render should not be requested"];
  }

  getContentRows(): number {
    return 10_000;
  }

  renderViewport(_width: number, rows: number, context?: RenderContext): string[] {
    this.viewportCalls += 1;
    context?.publish({
      id: "virtualized-elastic",
      column: 0,
      row: 0,
      width: 1,
      height: rows,
      handlePointer: () => {},
    });
    return Array.from({ length: rows }, (_, index) => `visible ${index}`);
  }

  hasContent(): boolean {
    return true;
  }

  get scrollOffset(): number {
    return 0;
  }

  setScrollOffset(): void {}

  invalidate(): void {}
}

class KeyboardOnlyEditor implements Component {
  readonly pointerPolicy = "none" as const;
  activations = 0;

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "editor",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations += 1;
      },
    });
    return ["compose", "footer"];
  }

  invalidate(): void {}
}

class StatefulTrailingAction implements Component {
  readonly pointerPolicy = "full" as const;
  readonly activations: string[] = [];
  renderCount = 0;

  render(width: number, context?: RenderContext): string[] {
    this.renderCount += 1;
    const label = `trailing ${this.renderCount}`;
    context?.publish({
      id: label,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations.push(label);
      },
    });
    return [label];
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
  void it("checks elastic content once per frame", () => {
    const elastic = new WheelScrollableElastic();
    const layout = new ViewportLayout(new Lines(["context"]), elastic, new Lines(["footer"]));
    const context: RenderContext = {
      publish: () => {},
      offset: () => context,
    };

    layout.renderViewport(20, 5, context);

    assert.strictEqual(elastic.hasContentChecks, 1);
  });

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

  void it("publishes trailing actions from the frame that was painted", async () => {
    const terminal = new VirtualTerminal(20, 2);
    const trailing = new StatefulTrailingAction();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new ViewportLayout(new Lines([]), new Lines([]), trailing));
    tui.setFocus(trailing);
    tui.start();
    await terminal.waitForRender();

    assert.deepStrictEqual(terminal.getViewport(), ["", "trailing 1"]);
    terminal.sendInput("\x1b[<0;1;2M");
    assert.deepStrictEqual(trailing.activations, ["trailing 1"]);
    assert.strictEqual(trailing.renderCount, 1);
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
    assert.strictEqual((writes.match(ALTERNATE_SCREEN_ENTER) ?? []).length, 1);
    assert.strictEqual((writes.match(ALTERNATE_SCREEN_EXIT) ?? []).length, 1);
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

  void it("gives active transcript content the frame before informational leading chrome", async () => {
    const terminal = new VirtualTerminal(20, 8);
    const transcript = new WheelScrollableElastic();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(
      new ViewportLayout(
        new Lines(["logo", "profile", "model", "skills", "hint"]),
        transcript,
        new Lines(["compose", "footer"]),
      ),
    );
    tui.start();
    await terminal.waitForRender();

    assert.deepStrictEqual(terminal.getViewport(), [
      "two",
      "three",
      "four",
      "five",
      "six",
      "seven",
      "compose",
      "footer",
    ]);
    tui.stop();
  });

  void it("does not materialize a virtualized elastic region before windowing it", async () => {
    const terminal = new VirtualTerminal(20, 6);
    const elastic = new VirtualizedElastic();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new ViewportLayout(new Lines(["context"]), elastic, new Lines(["footer"])));
    tui.start();
    await terminal.waitForRender();

    assert.strictEqual(elastic.renderCalls, 0);
    assert.ok(elastic.viewportCalls > 0);
    tui.stop();
  });

  void it("windows a scrollable elastic above the live tail and reconciles the offset", async () => {
    const terminal = new VirtualTerminal(20, 5);
    const transcript = new ScrollableTranscript();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(
      new ViewportLayout(new Lines(["context"]), transcript, new Lines(["compose", "footer"])),
    );
    tui.start();
    await terminal.waitForRender();
    // Tail-anchored at offset 0: 5 rows = 1 leading + 2 elastic + 2 trailing.
    assert.deepStrictEqual(terminal.getViewport(), [
      "context",
      "six",
      "seven",
      "compose",
      "footer",
    ]);

    transcript.offset = 3;
    tui.requestRender(true);
    await terminal.waitForRender();
    // 7 lines, budget 2, offset 3 → window [2, 4): older lines above the tail.
    assert.deepStrictEqual(terminal.getViewport(), [
      "context",
      "three",
      "four",
      "compose",
      "footer",
    ]);

    transcript.offset = 100;
    tui.requestRender(true);
    await terminal.waitForRender();
    // Out-of-window offsets clamp to the top and write back.
    assert.deepStrictEqual(terminal.getViewport(), ["context", "one", "two", "compose", "footer"]);
    assert.strictEqual(transcript.offset, 5);
    tui.stop();
  });

  void it("routes wheel over leading and trailing chrome to the elastic scroll", async () => {
    const terminal = new VirtualTerminal(20, 5);
    const elastic = new WheelScrollableElastic();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(
      new ViewportLayout(new Lines(["context"]), elastic, new Lines(["compose", "footer"])),
    );
    tui.start();
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["five", "six", "seven", "compose", "footer"]);
    // Footer at the bottom row: wheel there scrolls the elastic transcript.
    terminal.sendInput("\x1b[<64;1;5M");
    await terminal.waitForRender();
    assert.strictEqual(elastic.wheelNotches, 1);
    assert.strictEqual(elastic.offset, 1);
    assert.deepStrictEqual(terminal.getViewport(), ["four", "five", "six", "compose", "footer"]);
    // Wheel down returns toward the live tail.
    terminal.sendInput("\x1b[<65;1;5M");
    await terminal.waitForRender();
    assert.strictEqual(elastic.wheelNotches, 2);
    assert.strictEqual(elastic.offset, 0);
    assert.deepStrictEqual(terminal.getViewport(), ["five", "six", "seven", "compose", "footer"]);
    // Transcript content at the top row routes the same way.
    terminal.sendInput("\x1b[<64;1;1M");
    await terminal.waitForRender();
    assert.strictEqual(elastic.wheelNotches, 3);
    tui.stop();
  });

  void it("leases wheel-only routing while a keyboard-only editor keeps focus", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const elastic = new WheelScrollableElastic();
    const editor = new KeyboardOnlyEditor();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new ViewportLayout(new Lines(["logo"]), elastic, editor));
    tui.setFocus(editor);
    tui.start();
    await terminal.waitForRender();

    assert.ok(terminal.writes.includes(POINTER_TRACKING_CLICK));
    terminal.sendInput("\x1b[<64;1;8M");
    await terminal.waitForRender();
    assert.strictEqual(elastic.offset, 1);
    assert.strictEqual(elastic.wheelNotches, 1);

    terminal.sendInput("\x1b[<0;1;7M");
    terminal.sendInput("\x1b[<4;1;7M");
    assert.strictEqual(editor.activations, 0);
    tui.stop();
  });

  void it("maps scrollbar track clicks and thumb drags from oldest content to the tail", async () => {
    const terminal = new RecordingTerminal(20, 5);
    const elastic = new WheelScrollableElastic();
    const editor = new KeyboardOnlyEditor();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new ViewportLayout(new Lines(["logo"]), elastic, editor));
    tui.setFocus(editor);
    tui.start();
    await terminal.waitForRender();

    assert.strictEqual(elastic.offset, 0);
    assert.deepStrictEqual(terminal.getViewport(), ["five", "six", "seven", "compose", "footer"]);

    terminal.sendInput("\x1b[<4;20;1M");
    terminal.sendInput("\x1b[<4;20;1m");
    assert.strictEqual(elastic.offset, 0);
    assert.ok(!terminal.writes.includes(POINTER_TRACKING_FULL));

    terminal.sendInput("\x1b[<0;20;1M");
    assert.strictEqual(elastic.offset, 4);
    assert.strictEqual(terminal.writes.at(-1), POINTER_TRACKING_FULL);
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["one", "two", "three", "compose", "footer"]);

    terminal.sendInput("\x1b[<32;20;2M");
    assert.strictEqual(elastic.offset, 2);
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["three", "four", "five", "compose", "footer"]);

    terminal.sendInput("\x1b[<32;20;3M");
    assert.strictEqual(elastic.offset, 0);
    terminal.sendInput("\x1b[<0;20;3m");
    assert.strictEqual(terminal.writes.at(-1), POINTER_TRACKING_CLICK);
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["five", "six", "seven", "compose", "footer"]);

    terminal.sendInput("\x1b[<0;20;1M");
    terminal.sendInput("\x1b[<0;20;1m");
    assert.strictEqual(elastic.offset, 4);
    terminal.sendInput("\x1b[<0;20;3M");
    terminal.sendInput("\x1b[<0;20;3m");
    assert.strictEqual(elastic.offset, 0);

    elastic.lines.push("eight");
    tui.requestRender(true);
    await terminal.waitForRender();
    assert.deepStrictEqual(terminal.getViewport(), ["six", "seven", "eight", "compose", "footer"]);
    tui.stop();
  });

  void it("clamps a captured scrollbar grab when resize shrinks its thumb", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const elastic = new WheelScrollableElastic();
    const editor = new KeyboardOnlyEditor();
    const tui = new TUI(terminal);
    tui.setApplicationViewport(true);
    tui.addChild(new ViewportLayout(new Lines(["logo"]), elastic, editor));
    tui.setFocus(editor);
    tui.start();
    await terminal.waitForRender();

    terminal.sendInput("\x1b[<0;20;6M");
    assert.strictEqual(elastic.offset, 0);
    terminal.resize(20, 4);
    await terminal.waitForRender();
    terminal.sendInput("\x1b[<32;20;2M");
    assert.strictEqual(elastic.offset, 0);
    terminal.sendInput("\x1b[<0;20;2m");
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
    assert.strictEqual((terminal.writes.join("").match(ALTERNATE_SCREEN_ENTER) ?? []).length, 1);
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
    assert.doesNotMatch(terminal.writes.join(""), ALTERNATE_SCREEN_ANY);
  });
});
