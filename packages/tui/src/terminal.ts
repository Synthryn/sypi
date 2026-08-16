import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { setKittyProtocolActive } from "./keys.ts";
import { isNativeModifierPressed } from "./native-modifiers.ts";
import { StdinBuffer } from "./stdin-buffer.ts";

const cjsRequire = createRequire(import.meta.url);

const TERMINAL_PROGRESS_KEEPALIVE_MS = 1000;
const TERMINAL_PROGRESS_ACTIVE_SEQUENCE = "\x1b]9;4;3\x07";
const TERMINAL_PROGRESS_CLEAR_SEQUENCE = "\x1b]9;4;0;\x07";
const APPLE_TERMINAL_SHIFT_ENTER_SEQUENCE = "\x1b[13;2u";
const OPTION_ENTER_SEQUENCE = "\x1b[13;3u";
const DESIRED_KITTY_KEYBOARD_PROTOCOL_FLAGS = 7;
const KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS = 150;
const KITTY_KEYBOARD_PROTOCOL_QUERY = `\x1b[>${DESIRED_KITTY_KEYBOARD_PROTOCOL_FLAGS}u\x1b[?u\x1b[c`;

// Patterns built from the ESC code point so no control char appears literally
// in a regex (no-control-regex).
const ESC = "\x1b";
const KITTY_PROTOCOL_FLAGS_PATTERN = new RegExp(`^${ESC}\\[\\?(\\d+)u$`);
const DEVICE_ATTRIBUTES_PATTERN = new RegExp(`^${ESC}\\[\\?[\\d;]*c$`);
const KITTY_PROTOCOL_PREFIX_PATTERN = new RegExp(`^${ESC}\\[\\?[\\d;]*$`);

export type KeyboardProtocolNegotiationSequence =
  | { type: "kitty-flags"; flags: number }
  | { type: "device-attributes" };

export function parseKeyboardProtocolNegotiationSequence(
  sequence: string,
): KeyboardProtocolNegotiationSequence | undefined {
  const kittyFlags = sequence.match(KITTY_PROTOCOL_FLAGS_PATTERN);
  if (kittyFlags) {
    const flagsString = kittyFlags[1];
    if (flagsString === undefined) return undefined;
    return { type: "kitty-flags", flags: Number.parseInt(flagsString, 10) };
  }
  if (DEVICE_ATTRIBUTES_PATTERN.test(sequence)) {
    return { type: "device-attributes" };
  }
  return undefined;
}

function isKeyboardProtocolNegotiationSequencePrefix(sequence: string): boolean {
  return sequence === "\x1b[" || KITTY_PROTOCOL_PREFIX_PATTERN.test(sequence);
}

function terminalDimension(value: unknown): number | undefined {
  const dimension =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(dimension) && Number.isInteger(dimension) && dimension > 0
    ? dimension
    : undefined;
}

export function isAppleTerminalSession(): boolean {
  return process.platform === "darwin" && process.env["TERM_PROGRAM"] === "Apple_Terminal";
}

export function normalizeAppleTerminalInput(
  data: string,
  isAppleTerminal: boolean,
  isShiftPressed: boolean,
  isOptionPressed = false,
): string {
  // Some macOS terminals keep sending the legacy ESC+Return form for
  // Option+Enter after Kitty negotiation. Native modifier state disambiguates
  // it from the configured Shift+Enter mapping.
  if (data === "\x1b\r" && isOptionPressed && !isShiftPressed) return OPTION_ENTER_SEQUENCE;
  if (isAppleTerminal && data === "\r" && isShiftPressed)
    return APPLE_TERMINAL_SHIFT_ENTER_SEQUENCE;
  return data;
}

/**
 * Minimal terminal interface for TUI
 */
export interface Terminal {
  /** False when this host must keep temporary views in the normal buffer. */
  readonly supportsAlternateScreen?: boolean;
  // Start the terminal with input and resize handlers
  start(onInput: (data: string) => void, onResize: () => void): void;

  // Stop the terminal and restore state
  stop(): void;

  /**
   * Drain stdin before exiting to prevent Kitty key release events from
   * leaking to the parent shell over slow SSH connections.
   * @param maxMs - Maximum time to drain (default: 1000ms)
   * @param idleMs - Exit early if no input arrives within this time (default: 50ms)
   */
  drainInput(maxMs?: number, idleMs?: number): Promise<void>;

  // Write output to terminal
  write(data: string): void;

  // Get terminal dimensions
  get columns(): number;
  get rows(): number;

  // Whether Kitty keyboard protocol is active
  get kittyProtocolActive(): boolean;

  // Cursor positioning (relative to current position)
  moveBy(lines: number): void; // Move cursor up (negative) or down (positive) by N lines

  // Cursor visibility
  hideCursor(): void; // Hide the cursor
  showCursor(): void; // Show the cursor

  // Clear operations
  clearLine(): void; // Clear current line
  clearFromCursor(): void; // Clear from cursor to end of screen
  clearScreen(): void; // Clear entire screen and move cursor to (0,0)

  // Title operations
  setTitle(title: string): void; // Set terminal window title

  // Progress indicator (OSC 9;4)
  setProgress(active: boolean): void;
}

/**
 * Real terminal using process.stdin/stdout
 */
export class ProcessTerminal implements Terminal {
  get supportsAlternateScreen(): boolean {
    return process.stdout.isTTY && process.env["SYPI_TUI_SAFE_MODE"] !== "1";
  }
  private wasRaw = false;
  private inputHandler: ((data: string) => void) | undefined;
  private resizeHandler: (() => void) | undefined;
  private kittyProtocolActiveState = false;
  private modifyOtherKeysActiveState = false;
  private keyboardProtocolPushed = false;
  private keyboardProtocolNegotiationBuffer = "";
  private keyboardProtocolBufferFlushTimer: ReturnType<typeof setTimeout> | undefined;
  private stdinBuffer: StdinBuffer | undefined;
  private stdinDataHandler: ((data: string) => void) | undefined;
  private progressInterval: ReturnType<typeof setInterval> | undefined;
  private writeLogPath = (() => {
    const env = process.env["SYPI_TUI_WRITE_LOG"] || "";
    if (!env) return "";
    try {
      if (fs.statSync(env).isDirectory()) {
        const now = new Date();
        const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}-${String(now.getSeconds()).padStart(2, "0")}`;
        return path.join(env, `tui-${ts}-${process.pid}.log`);
      }
    } catch {
      // Not an existing directory - use as-is (file path)
    }
    return env;
  })();
  private writeLogSecured = false;

  get kittyProtocolActive(): boolean {
    return this.kittyProtocolActiveState;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.inputHandler = onInput;
    this.resizeHandler = onResize;

    // Save previous state and enable raw mode
    this.wasRaw = process.stdin.isRaw || false;
    if (process.stdin.setRawMode) {
      process.stdin.setRawMode(true);
    }
    process.stdin.setEncoding("utf8");
    process.stdin.resume();

    // Enable bracketed paste mode - terminal will wrap pastes in \x1b[200~ ... \x1b[201~
    process.stdout.write("\x1b[?2004h");

    // Set up resize handler immediately
    process.stdout.on("resize", this.resizeHandler);

    // Refresh terminal dimensions - they may be stale after suspend/resume
    // (SIGWINCH is lost while process is stopped). Unix only.
    if (process.platform !== "win32") {
      process.kill(process.pid, "SIGWINCH");
    }

    // On Windows, enable ENABLE_VIRTUAL_TERMINAL_INPUT so the console sends
    // VT escape sequences (e.g. \x1b[Z for Shift+Tab) instead of raw console
    // events that lose modifier information. Must run AFTER setRawMode(true)
    // since that resets console mode flags.
    this.enableWindowsVTInput();

    // Query Kitty keyboard protocol and fall back to modifyOtherKeys when DA confirms no Kitty response.
    // See: https://sw.kovidgoyal.net/kitty/keyboard-protocol/
    this.queryAndEnableKittyProtocol();
  }

  /**
   * Set up StdinBuffer to split batched input into individual sequences.
   * This ensures components receive single events, making matchesKey/isKeyRelease work correctly.
   *
   * Also watches for Kitty protocol response and enables it when detected.
   * This is done here (after stdinBuffer parsing) rather than on raw stdin
   * to handle the case where the response arrives split across multiple events.
   */
  private setupStdinBuffer(): void {
    this.stdinBuffer = new StdinBuffer({ timeout: 10 });

    // Forward individual sequences to the input handler
    this.stdinBuffer.on("data", (sequence) => {
      const negotiationSequence = this.readKeyboardProtocolNegotiationSequence(sequence);
      if (negotiationSequence === "pending") {
        this.scheduleKeyboardProtocolNegotiationBufferFlush();
        return; // Wait briefly for the rest of a split Kitty response.
      }
      if (this.handleKeyboardProtocolNegotiationSequence(negotiationSequence)) {
        return;
      }

      this.forwardInputSequence(sequence);
    });

    // Re-wrap paste content with bracketed paste markers for existing editor handling
    this.stdinBuffer.on("paste", (content) => {
      if (this.inputHandler) {
        this.inputHandler(`\x1b[200~${content}\x1b[201~`);
      }
    });

    // Handler that pipes stdin data through the buffer
    this.stdinDataHandler = (data: string) => {
      this.stdinBuffer?.process(data);
    };
  }

  /**
   * Query terminal for Kitty keyboard protocol support and enable it if available.
   *
   * Kitty's progressive enhancement detection requires requesting the desired
   * flags before querying them. The trailing DA query is a sentinel supported by
   * terminals that do not know Kitty keyboard protocol; receiving DA before a
   * Kitty response enables modifyOtherKeys fallback without a startup timeout.
   *
   * The requested flags are:
   * - 1 = disambiguate escape codes
   * - 2 = report event types (press/repeat/release)
   * - 4 = report alternate keys (shifted key, base layout key)
   */
  private queryAndEnableKittyProtocol(): void {
    this.setupStdinBuffer();
    if (this.stdinDataHandler) {
      process.stdin.on("data", this.stdinDataHandler);
    }
    this.keyboardProtocolPushed = true;
    this.clearKeyboardProtocolNegotiationBuffer();
    process.stdout.write(KITTY_KEYBOARD_PROTOCOL_QUERY);
  }

  private handleKeyboardProtocolNegotiationSequence(
    negotiationSequence: KeyboardProtocolNegotiationSequence | undefined,
  ): boolean {
    if (!negotiationSequence) return false;
    this.clearKeyboardProtocolNegotiationBuffer();
    if (negotiationSequence.type === "kitty-flags") {
      if (negotiationSequence.flags !== 0) {
        this.disableModifyOtherKeys();
        if (!this.kittyProtocolActiveState) {
          this.kittyProtocolActiveState = true;
          setKittyProtocolActive(true);
        }
      } else {
        this.enableModifyOtherKeys();
      }
      return true;
    }

    if (!this.kittyProtocolActiveState) {
      this.enableModifyOtherKeys();
    }
    return true;
  }

  private readKeyboardProtocolNegotiationSequence(
    sequence: string,
  ): KeyboardProtocolNegotiationSequence | "pending" | undefined {
    if (this.keyboardProtocolNegotiationBuffer) {
      const bufferedSequence = this.keyboardProtocolNegotiationBuffer + sequence;
      const negotiationSequence = parseKeyboardProtocolNegotiationSequence(bufferedSequence);
      if (negotiationSequence) {
        this.clearKeyboardProtocolNegotiationBuffer();
        return negotiationSequence;
      }
      if (isKeyboardProtocolNegotiationSequencePrefix(bufferedSequence)) {
        this.setKeyboardProtocolNegotiationBuffer(bufferedSequence);
        return "pending";
      }
      this.flushKeyboardProtocolNegotiationBufferAsInput();
    }

    const negotiationSequence = parseKeyboardProtocolNegotiationSequence(sequence);
    if (negotiationSequence) return negotiationSequence;
    if (isKeyboardProtocolNegotiationSequencePrefix(sequence)) {
      this.setKeyboardProtocolNegotiationBuffer(sequence);
      return "pending";
    }
    return undefined;
  }

  private setKeyboardProtocolNegotiationBuffer(sequence: string): void {
    this.clearKeyboardProtocolNegotiationBufferFlushTimer();
    this.keyboardProtocolNegotiationBuffer = sequence;
  }

  private clearKeyboardProtocolNegotiationBuffer(): void {
    this.clearKeyboardProtocolNegotiationBufferFlushTimer();
    this.keyboardProtocolNegotiationBuffer = "";
  }

  private flushKeyboardProtocolNegotiationBufferAsInput(): void {
    if (!this.keyboardProtocolNegotiationBuffer) return;
    const sequence = this.keyboardProtocolNegotiationBuffer;
    this.clearKeyboardProtocolNegotiationBuffer();
    this.forwardInputSequence(sequence);
  }

  private scheduleKeyboardProtocolNegotiationBufferFlush(): void {
    if (!this.keyboardProtocolNegotiationBuffer || this.keyboardProtocolBufferFlushTimer) return;
    this.keyboardProtocolBufferFlushTimer = setTimeout(() => {
      this.keyboardProtocolBufferFlushTimer = undefined;
      this.flushKeyboardProtocolNegotiationBufferAsInput();
    }, KEYBOARD_PROTOCOL_RESPONSE_FRAGMENT_TIMEOUT_MS);
  }

  private clearKeyboardProtocolNegotiationBufferFlushTimer(): void {
    if (!this.keyboardProtocolBufferFlushTimer) return;
    clearTimeout(this.keyboardProtocolBufferFlushTimer);
    this.keyboardProtocolBufferFlushTimer = undefined;
  }

  private forwardInputSequence(sequence: string): void {
    if (!this.inputHandler) return;
    const isAppleTerminal = sequence === "\r" && isAppleTerminalSession();
    const isModifierEnter = sequence === "\r" || sequence === "\x1b\r";
    const isShiftPressed = isModifierEnter && isNativeModifierPressed("shift");
    const isOptionPressed = sequence === "\x1b\r" && isNativeModifierPressed("option");
    const input = normalizeAppleTerminalInput(
      sequence,
      isAppleTerminal,
      isShiftPressed,
      isOptionPressed,
    );
    this.inputHandler(input);
  }

  private enableModifyOtherKeys(): void {
    if (this.kittyProtocolActiveState || this.modifyOtherKeysActiveState) return;
    process.stdout.write("\x1b[>4;2m");
    this.modifyOtherKeysActiveState = true;
  }

  private disableModifyOtherKeys(): void {
    if (!this.modifyOtherKeysActiveState) return;
    process.stdout.write("\x1b[>4;0m");
    this.modifyOtherKeysActiveState = false;
  }

  /**
   * On Windows, add ENABLE_VIRTUAL_TERMINAL_INPUT (0x0200) to the stdin
   * console handle so the terminal sends VT sequences for modified keys
   * (e.g. \x1b[Z for Shift+Tab). Without this, libuv's ReadConsoleInputW
   * discards modifier state and Shift+Tab arrives as plain \t.
   */
  private enableWindowsVTInput(): void {
    if (process.platform !== "win32") return;
    try {
      const arch = process.arch;
      if (arch !== "x64" && arch !== "arm64") return;

      // Dynamic require so non-Windows and bundled/browser paths never load the
      // native helper. In the npm package native/ is next to dist/; in compiled
      // binary archives native/ is copied next to the executable.
      const moduleDir = path.dirname(fileURLToPath(import.meta.url));
      const nativePath = path.join(
        "native",
        "win32",
        "prebuilds",
        `win32-${arch}`,
        "win32-console-mode.node",
      );
      const candidates = [
        path.join(moduleDir, "..", nativePath),
        path.join(moduleDir, nativePath),
        path.join(path.dirname(process.execPath), nativePath),
      ];
      for (const modulePath of candidates) {
        try {
          const helper = cjsRequire(modulePath) as { enableVirtualTerminalInput?: () => boolean };
          helper.enableVirtualTerminalInput?.();
          return;
        } catch {
          // Try the next possible packaging location.
        }
      }
    } catch {
      // The native helper is unavailable. Shift+Tab will match Tab.
    }
  }

  async drainInput(maxMs = 1000, idleMs = 50): Promise<void> {
    // Keep terminal modes active while draining. Kitty keeps keyboard-mode
    // stacks per screen, so TUI.stop() must restore the alternate screen before
    // terminal.stop() pops the mode that was pushed on the main screen.
    this.clearKeyboardProtocolNegotiationBuffer();

    const previousHandler = this.inputHandler;
    this.inputHandler = undefined;

    let lastDataTime = Date.now();
    const onData = () => {
      lastDataTime = Date.now();
    };

    process.stdin.on("data", onData);
    const endTime = Date.now() + maxMs;

    try {
      while (true) {
        const now = Date.now();
        const timeLeft = endTime - now;
        if (timeLeft <= 0) break;
        if (now - lastDataTime >= idleMs) break;
        await new Promise((resolve) => setTimeout(resolve, Math.min(idleMs, timeLeft)));
      }
    } finally {
      process.stdin.removeListener("data", onData);
      this.inputHandler = previousHandler;
    }
  }

  stop(): void {
    if (this.clearProgressInterval()) {
      process.stdout.write(TERMINAL_PROGRESS_CLEAR_SEQUENCE);
    }

    // Disable bracketed paste mode
    process.stdout.write("\x1b[?2004l");

    const shouldDisableKittyProtocol = this.keyboardProtocolPushed || this.kittyProtocolActiveState;
    this.clearKeyboardProtocolNegotiationBuffer();

    // Disable Kitty keyboard protocol during final terminal teardown.
    if (shouldDisableKittyProtocol) {
      process.stdout.write("\x1b[<u");
      this.keyboardProtocolPushed = false;
      this.kittyProtocolActiveState = false;
      setKittyProtocolActive(false);
    }
    this.disableModifyOtherKeys();

    // Clean up StdinBuffer
    if (this.stdinBuffer) {
      this.stdinBuffer.destroy();
      this.stdinBuffer = undefined;
    }

    // Remove event handlers
    if (this.stdinDataHandler) {
      process.stdin.removeListener("data", this.stdinDataHandler);
      this.stdinDataHandler = undefined;
    }
    this.inputHandler = undefined;
    if (this.resizeHandler) {
      process.stdout.removeListener("resize", this.resizeHandler);
      this.resizeHandler = undefined;
    }

    // Pause stdin to prevent any buffered input (e.g., Ctrl+D) from being
    // re-interpreted after raw mode is disabled. This fixes a race condition
    // where Ctrl+D could close the parent shell over SSH.
    process.stdin.pause();

    // Restore raw mode state
    if (process.stdin.setRawMode) {
      process.stdin.setRawMode(this.wasRaw);
    }
  }

  write(data: string): void {
    process.stdout.write(data);
    if (this.writeLogPath) {
      try {
        // The log replays everything the terminal rendered, which includes any
        // secret the user typed at a prompt, so it stays owner-only. `mode`
        // only applies when the file is created; a log left behind by an
        // earlier run is narrowed once per process instead.
        fs.appendFileSync(this.writeLogPath, data, { encoding: "utf8", mode: 0o600 });
        if (!this.writeLogSecured) {
          this.writeLogSecured = true;
          fs.chmodSync(this.writeLogPath, 0o600);
        }
      } catch {
        // Ignore logging errors
      }
    }
  }

  get columns(): number {
    return (
      terminalDimension(process.stdout.columns) ?? terminalDimension(process.env["COLUMNS"]) ?? 80
    );
  }

  get rows(): number {
    return terminalDimension(process.stdout.rows) ?? terminalDimension(process.env["LINES"]) ?? 24;
  }

  moveBy(lines: number): void {
    if (lines > 0) {
      // Move down
      process.stdout.write(`\x1b[${lines}B`);
    } else if (lines < 0) {
      // Move up
      process.stdout.write(`\x1b[${-lines}A`);
    }
    // lines === 0: no movement
  }

  hideCursor(): void {
    process.stdout.write("\x1b[?25l");
  }

  showCursor(): void {
    process.stdout.write("\x1b[?25h");
  }

  clearLine(): void {
    process.stdout.write("\x1b[K");
  }

  clearFromCursor(): void {
    process.stdout.write("\x1b[J");
  }

  clearScreen(): void {
    process.stdout.write("\x1b[2J\x1b[H"); // Clear screen and move to home (1,1)
  }

  setTitle(title: string): void {
    // OSC 0;title BEL - set terminal window title
    process.stdout.write(`\x1b]0;${title}\x07`);
  }

  setProgress(active: boolean): void {
    if (active) {
      // OSC 9;4;3 - indeterminate progress
      process.stdout.write(TERMINAL_PROGRESS_ACTIVE_SEQUENCE);
      if (!this.progressInterval) {
        this.progressInterval = setInterval(() => {
          process.stdout.write(TERMINAL_PROGRESS_ACTIVE_SEQUENCE);
        }, TERMINAL_PROGRESS_KEEPALIVE_MS);
      }
    } else {
      this.clearProgressInterval();
      // OSC 9;4;0 - clear progress
      process.stdout.write(TERMINAL_PROGRESS_CLEAR_SEQUENCE);
    }
  }

  private clearProgressInterval(): boolean {
    if (!this.progressInterval) return false;
    clearInterval(this.progressInterval);
    this.progressInterval = undefined;
    return true;
  }
}
