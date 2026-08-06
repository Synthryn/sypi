import type { Terminal } from "../src/terminal.ts";

/**
 * Terminal double that records the raw byte stream a TUI writes. Tests that
 * assert on escape sequences use this; tests that assert on rendered cells use
 * VirtualTerminal, which runs a real emulator over the same bytes.
 */
export class RecordingTerminal implements Terminal {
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
