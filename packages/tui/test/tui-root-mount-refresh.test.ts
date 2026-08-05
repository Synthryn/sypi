import assert from "node:assert";
import { describe, it } from "node:test";
import { Text } from "../src/components/text.ts";
import type { PointerIntent, RenderContext } from "../src/pointer-regions.ts";
import type { Terminal } from "../src/terminal.ts";
import { TUI, type Component } from "../src/tui.ts";

class RecordingTerminal implements Terminal {
  columns: number;
  rows: number;
  readonly kittyProtocolActive = false;
  readonly writes: string[] = [];
  private input: ((data: string) => void) | undefined;

  constructor(columns = 20, rows = 12) {
    this.columns = columns;
    this.rows = rows;
  }

  start(input: (data: string) => void, _onResize: () => void): void {
    this.input = input;
  }

  stop(): void {
    this.input = undefined;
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
}

class ClickAction implements Component {
  readonly activations: PointerIntent[] = [];
  private readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: this.id,
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") this.activations.push(intent);
      },
    });
    return [this.id];
  }

  invalidate(): void {}
}

async function settleFrame(): Promise<void> {
  await new Promise<void>((resolve) => process.nextTick(resolve));
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
}

void describe("TUI root-mount refresh pointer regions", () => {
  void it("keeps registered regions live across addChild with unchanged geometry", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const action = new ClickAction("action");
    tui.addChild(action);
    tui.start();
    await settleFrame();

    // Root-mount churn: append a footer. The render is throttled, so this
    // click lands in the interim window where the stale frame is still what
    // the user sees; the published region must survive and route it.
    tui.addChild(new Text("footer"));
    terminal.sendInput("\x1b[<0;1;1M");

    assert.strictEqual(action.activations.length, 1);
    tui.stop();
  });

  void it("keeps sibling regions live when removeChild detaches another subtree", async () => {
    const terminal = new RecordingTerminal();
    const tui = new TUI(terminal);
    const header = new ClickAction("header");
    const body = new ClickAction("body");
    tui.addChild(header);
    tui.addChild(body);
    tui.start();
    await settleFrame();

    tui.removeChild(header);
    // Body rendered on the second frame row; its region must still route
    // while the detached header's must not.
    terminal.sendInput("\x1b[<0;1;2M");
    terminal.sendInput("\x1b[<0;1;1M");

    assert.strictEqual(body.activations.length, 1);
    assert.strictEqual(header.activations.length, 0);
    tui.stop();
  });
});
