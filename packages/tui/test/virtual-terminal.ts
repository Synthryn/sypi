import xterm, { type Terminal as XtermTerminalType } from "@xterm/headless";
import type { Terminal } from "../src/terminal.ts";

// Extract Terminal class from the module
const XtermTerminal = xterm.Terminal;

/**
 * Virtual terminal for testing using xterm.js for accurate terminal emulation
 */
export class VirtualTerminal implements Terminal {
  get supportsAlternateScreen(): boolean {
    return true;
  }
  private xterm: XtermTerminalType;
  private inputHandler?: (data: string) => void;
  private resizeHandler?: () => void;
  #columns: number;
  #rows: number;

  constructor(columns = 80, rows = 24) {
    this.#columns = columns;
    this.#rows = rows;

    // Create xterm instance with specified dimensions
    this.xterm = new XtermTerminal({
      cols: columns,
      rows: rows,
      // Disable all interactive features for testing
      disableStdin: true,
      allowProposedApi: true,
    });
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.inputHandler = onInput;
    this.resizeHandler = onResize;
    // Enable bracketed paste mode for consistency with ProcessTerminal
    this.xterm.write("\x1b[?2004h");
  }

  async drainInput(_maxMs?: number, _idleMs?: number): Promise<void> {
    // No-op for virtual terminal - no stdin to drain
  }

  stop(): void {
    // Disable bracketed paste mode
    this.xterm.write("\x1b[?2004l");
    this.inputHandler = undefined;
    this.resizeHandler = undefined;
  }

  write(data: string): void {
    this.xterm.write(data);
  }

  get columns(): number {
    return this.#columns;
  }

  get rows(): number {
    return this.#rows;
  }

  get kittyProtocolActive(): boolean {
    // Virtual terminal always reports Kitty protocol as active for testing
    return true;
  }

  moveBy(lines: number): void {
    if (lines > 0) {
      // Move down
      this.xterm.write(`\x1b[${lines}B`);
    } else if (lines < 0) {
      // Move up
      this.xterm.write(`\x1b[${-lines}A`);
    }
    // lines === 0: no movement
  }

  hideCursor(): void {
    this.xterm.write("\x1b[?25l");
  }

  showCursor(): void {
    this.xterm.write("\x1b[?25h");
  }

  clearLine(): void {
    this.xterm.write("\x1b[K");
  }

  clearFromCursor(): void {
    this.xterm.write("\x1b[J");
  }

  clearScreen(): void {
    this.xterm.write("\x1b[2J\x1b[H"); // Clear screen and move to home (1,1)
  }

  setTitle(title: string): void {
    // OSC 0;title BEL - set terminal window title
    this.xterm.write(`\x1b]0;${title}\x07`);
  }

  setProgress(_active: boolean): void {}

  // Test-specific methods not in Terminal interface

  /**
   * Simulate keyboard input
   */
  sendInput(data: string): void {
    if (this.inputHandler) {
      this.inputHandler(data);
    }
  }

  /**
   * Resize the terminal
   */
  resize(columns: number, rows: number): void {
    this.#columns = columns;
    this.#rows = rows;
    this.xterm.resize(columns, rows);
    if (this.resizeHandler) {
      this.resizeHandler();
    }
  }

  /**
   * Wait for all pending writes to complete. Viewport and scroll buffer will be updated.
   */
  async flush(): Promise<void> {
    // Write an empty string to ensure all previous writes are flushed
    return new Promise<void>((resolve) => {
      this.xterm.write("", () => resolve());
    });
  }

  /** Get the visible viewport. Call flush() first if writes are still pending. */
  getViewport(): string[] {
    const lines: string[] = [];
    const buffer = this.xterm.buffer.active;

    // Get only the visible lines (viewport)
    for (let i = 0; i < this.xterm.rows; i++) {
      const line = buffer.getLine(buffer.viewportY + i);
      if (line) {
        lines.push(line.translateToString(true));
      } else {
        lines.push("");
      }
    }

    return lines;
  }

  /** Whether one rendered cell carries SGR faint/dim intensity. */
  isCellDim(row: number, column: number): boolean {
    return Boolean(this.xterm.buffer.active.getLine(row)?.getCell(column)?.isDim());
  }

  /** Whether one rendered cell uses the terminal's default background. */
  isCellBackgroundDefault(row: number, column: number): boolean {
    const cell = this.xterm.buffer.active.getLine(row)?.getCell(column);
    return cell === undefined || cell.getBgColorMode() === 0;
  }

  /**
   * Clear the terminal viewport
   */
  clear(): void {
    this.xterm.clear();
  }

  /**
   * Reset the terminal completely
   */
  reset(): void {
    this.xterm.reset();
  }

  /** Wait for TUI's throttled render pipeline to settle. */
  async waitForRender(): Promise<void> {
    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await this.flush();
  }
}
