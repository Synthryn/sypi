/**
 * test/e2e/virtual-terminal — a pi-tui `Terminal` backed by a real VT emulator.
 *
 * `@xterm/headless` gives us a spec-grade terminal state machine with no PTY and
 * no rendering: every byte pi-tui's `TUI` paints (`write`) is fed into the
 * emulator, and the resulting screen grid is read back with `viewport()`. That
 * closes the loop the mock harness can't — real differential renders, cursor
 * moves, clears and reflow are interpreted exactly as a terminal would, so an
 * assertion on `viewport()` is an assertion on what a user would actually see.
 *
 * Two byte directions are kept strictly separate (this is the whole point):
 *   - `write(bytes)` — paint bytes FROM the app INTO the emulator (screen state).
 *   - `sendInput(bytes)` — keystroke/mouse bytes FROM the "user" to the app's
 *     registered `onInput` handler, delivered untouched (no re-encoding).
 *
 * The cursor/clear methods mirror `ProcessTerminal`'s exact escape sequences so
 * emulator state stays faithful even though `TUI.doRender` drives everything
 * through `write`. `flush()` drains the emulator's async write buffer before a
 * `viewport()` read so the grid is settled.
 */
import { Terminal as Xterm } from "@xterm/headless";
import type { Terminal } from "@earendil-works/pi-tui";

export class VirtualTerminal implements Terminal {
  private readonly term: Xterm;
  private inputHandler: ((data: string) => void) | undefined;
  private resizeHandler: (() => void) | undefined;
  private cols: number;
  private rowsCount: number;

  constructor(cols = 80, rows = 24) {
    this.cols = cols;
    this.rowsCount = rows;
    this.term = new Xterm({ cols, rows, allowProposedApi: true });
  }

  // --- pi-tui Terminal contract -------------------------------------------

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.inputHandler = onInput;
    this.resizeHandler = onResize;
  }

  stop(): void {
    this.inputHandler = undefined;
    this.resizeHandler = undefined;
  }

  drainInput(): Promise<void> {
    return Promise.resolve();
  }

  write(data: string): void {
    this.term.write(data);
  }

  get columns(): number {
    return this.cols;
  }

  get rows(): number {
    return this.rowsCount;
  }

  get kittyProtocolActive(): boolean {
    return false;
  }

  moveBy(lines: number): void {
    if (lines > 0) this.term.write(`\x1b[${lines}B`);
    else if (lines < 0) this.term.write(`\x1b[${-lines}A`);
  }

  hideCursor(): void {
    this.term.write("\x1b[?25l");
  }

  showCursor(): void {
    this.term.write("\x1b[?25h");
  }

  clearLine(): void {
    this.term.write("\x1b[K");
  }

  clearFromCursor(): void {
    this.term.write("\x1b[J");
  }

  clearScreen(): void {
    this.term.write("\x1b[2J\x1b[H");
  }

  setTitle(): void {
    // Window title has no effect on the screen grid — nothing to emulate.
  }

  setProgress(): void {
    // Progress reporting (OSC) has no effect on the screen grid.
  }

  // --- test driver surface ------------------------------------------------

  /** Deliver keystroke/mouse bytes to the app's `onInput` handler, untouched. */
  sendInput(bytes: string): void {
    this.inputHandler?.(bytes);
  }

  /** Resize the emulator, update reported dims, and fire the app's `onResize`. */
  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rowsCount = rows;
    this.term.resize(cols, rows);
    this.resizeHandler?.();
  }

  /** Await the emulator's async write buffer draining (call before `viewport`). */
  flush(): Promise<void> {
    return new Promise<void>((resolve) => this.term.write("", resolve));
  }

  /** The visible viewport as right-trimmed lines (exactly `rows` entries). */
  viewport(): string[] {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < this.rowsCount; y += 1) {
      const line = buffer.getLine(buffer.baseY + y);
      lines.push(line ? line.translateToString(true) : "");
    }
    return lines;
  }
}
