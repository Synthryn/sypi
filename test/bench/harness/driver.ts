/**
 * test/bench/harness/driver — a Playwright-style user-simulation driver for a
 * real terminal program, backed by node-pty + `@xterm/headless`.
 *
 * A `TerminalSession` spawns a real child at a fixed geometry inside a pty,
 * feeds every byte the child emits into a spec-grade VT emulator, and reads the
 * settled screen grid back with `viewport()` — so an assertion on the grid is an
 * assertion on what a user would actually see. Keystrokes, pastes, mouse bytes
 * and resizes travel the other direction, delivered to the pty untouched, so the
 * child interprets them exactly as it would from a human at a real terminal.
 *
 * HARD BOUNDARY: this file (and its sibling `mock-model.ts`) import ZERO project
 * code — only Node builtins and the two test-only npm deps. The driver is a
 * general terminal-automation kit, owned by the bench tier (`test/bench`); it
 * previously lived under the (now-removed) e2e user tier and was ported here
 * verbatim since bench is its only remaining consumer.
 *
 * Reliability contract (mirrors the ticket): synchronisation is always a
 * `waitFor` poll against the screen predicate — never a fixed sleep. The poll
 * interval is a cadence, not a synchronisation delay. `snapshot()` redacts the
 * volatile cells (cost, throughput, elapsed, spinner, context %, temp paths) so
 * a normalised screen is stable across runs.
 */
import { spawn as ptySpawn, type IPty } from "node-pty";
import { Terminal as Xterm } from "@xterm/headless";
import { ensurePtyHelperExecutable } from "./pty-helper.ts";

/** Named keystrokes → the raw bytes a real terminal emits. */
export const KEYS = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  enter: "\r",
  escape: "\x1b",
  tab: "\t",
  space: " ",
  backspace: "\x7f",
  delete: "\x1b[3~",
  home: "\x1b[H",
  end: "\x1b[F",
  ctrlC: "\x03",
  ctrlD: "\x04",
  ctrlO: "\x0f",
} as const;

export type KeyName = keyof typeof KEYS;

export interface DriverOptions {
  /** Executable to spawn (e.g. the node binary running the target CLI). */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly cols?: number;
  readonly rows?: number;
  /** Terminal identity exported by node-pty; defaults to xterm-256color. */
  readonly terminalName?: string;
  /** How long to wait for the child to emit its first byte before failing. */
  readonly spawnTimeoutMs?: number;
}

export interface WaitOptions {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  /** Prefixed to the failure message so a timeout names what it waited for. */
  readonly message?: string;
}

export interface SnapshotOptions {
  /** Extra redaction patterns applied on top of the volatile-cell defaults. */
  readonly redact?: readonly RegExp[];
}

export interface MouseOptions {
  /** SGR button code (0 = left, 1 = middle, 2 = right, 64/65 = wheel). */
  readonly button?: number;
  /** Emit a button-release (`m`) instead of a press (`M`). */
  readonly release?: boolean;
}

const DEFAULT_COLS = 100;
const DEFAULT_ROWS = 30;
const DEFAULT_SPAWN_TIMEOUT_MS = 20_000;
const DEFAULT_WAIT_TIMEOUT_MS = 15_000;
const DEFAULT_WAIT_INTERVAL_MS = 50;
const DISPOSE_GRACE_MS = 1_500;

/**
 * Volatile screen cells that differ run-to-run. Redacted before a snapshot so a
 * normalised screen is a deterministic assertion target. Order matters — the
 * temp-path rule runs before the shorter numeric rules so it can swallow a whole
 * path in one token.
 */
const DEFAULT_REDACTIONS: readonly RegExp[] = [
  /\/private\/var\/folders\/\S+/g, // macOS temp dirs (agent/project roots)
  /\/var\/folders\/\S+/g,
  /\/tmp\/\S+/g,
  /\bv\d+\.\d+\.\d+\b/g, // pi version banner
  /\$\d[\d,]*\.?\d*/g, // cost
  /\d+(?:\.\d+)?\s*(?:tok\/s|tps)/gi, // throughput
  /\d+(?:\.\d+)?\s*ms\b/g, // ttft / latency
  /\b\d+(?:\.\d+)?\s*s\b/g, // elapsed seconds
  /\d+(?:\.\d+)?%/g, // context / cache percentages
  /\b\d+(?:\.\d+)?k\b/g, // token counts (e.g. 200k)
  /\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/g, // dates / timestamps
  // Braille spinners (U+2800-28FF) + box-drawing/blocks/geometric (U+2500-25FF),
  // written as escapes: literal glyphs in that range trip the repo glyph gate.
  /[\u2800-\u28ff\u2500-\u25ff]/gu,
];

const REDACTION_MARK = "§";

/** Redact volatile cells so a screen is stable across runs. */
export function normalizeScreen(screen: string, extra: readonly RegExp[] = []): string {
  let out = screen;
  for (const pattern of [...DEFAULT_REDACTIONS, ...extra]) {
    out = out.replace(pattern, REDACTION_MARK);
  }
  // Collapse trailing whitespace each line so padding differences do not matter.
  return out
    .split("\n")
    .map((line) => line.replace(/\s+$/u, ""))
    .join("\n");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A live pty-backed session: drive input, read the grid, wait on predicates. */
export class TerminalSession {
  private readonly term: Xterm;
  private readonly proc: IPty;
  private readonly rows: number;
  private log = "";
  private exitCode: number | undefined;
  private readonly exitPromise: Promise<number>;

  private constructor(proc: IPty, term: Xterm, rows: number) {
    this.proc = proc;
    this.term = term;
    this.rows = rows;
    this.exitPromise = new Promise<number>((resolve) => {
      proc.onExit(({ exitCode }) => {
        this.exitCode = exitCode;
        resolve(exitCode);
      });
    });
    proc.onData((data) => {
      this.log += data;
      this.term.write(data);
    });
  }

  /** Spawn the child in a pty and resolve once it emits its first byte. */
  static async start(options: DriverOptions): Promise<TerminalSession> {
    const cols = options.cols ?? DEFAULT_COLS;
    const rows = options.rows ?? DEFAULT_ROWS;
    const term = new Xterm({ cols, rows, allowProposedApi: true });
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.env ?? process.env)) {
      if (typeof value === "string") env[key] = value;
    }
    ensurePtyHelperExecutable();
    const proc = ptySpawn(options.command, [...options.args], {
      name: options.terminalName ?? "xterm-256color",
      cols,
      rows,
      cwd: options.cwd,
      env,
    });
    const session = new TerminalSession(proc, term, rows);
    await session.waitForFirstByte(options.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS);
    return session;
  }

  private async waitForFirstByte(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.log.length === 0) {
      if (this.exitCode !== undefined) {
        throw new Error(`child exited (code ${this.exitCode}) before emitting any output`);
      }
      if (Date.now() > deadline) {
        throw new Error(`child produced no output within ${timeoutMs}ms of spawn`);
      }
      await delay(DEFAULT_WAIT_INTERVAL_MS);
    }
  }

  /** Type raw text as if entered at the keyboard (no trailing newline added). */
  type(text: string): void {
    this.proc.write(text);
  }

  /** Send a named key's byte sequence. */
  press(key: KeyName): void {
    this.proc.write(KEYS[key]);
  }

  /** Send arbitrary bytes (a raw escape sequence or key combo) untouched. */
  send(bytes: string): void {
    this.proc.write(bytes);
  }

  /**
   * Type a line and submit it in a single write (`text` + Enter). Sending the
   * newline in the same burst as the text is deterministic: it beats the
   * slash-command autocomplete popup, whose render would otherwise swallow a
   * separately-timed Enter. Use this to run a command or send a chat message.
   */
  run(text: string): void {
    this.proc.write(`${text}\r`);
  }

  /** Paste text wrapped in bracketed-paste markers, as a terminal paste does. */
  paste(text: string): void {
    this.proc.write(`\x1b[200~${text}\x1b[201~`);
  }

  /** Send an SGR (1006) mouse event at a 1-based cell. */
  mouse(col: number, row: number, options: MouseOptions = {}): void {
    const button = options.button ?? 0;
    const finalByte = options.release === true ? "m" : "M";
    this.proc.write(`\x1b[<${button};${col};${row}${finalByte}`);
  }

  /** Resize the pty (delivers SIGWINCH to the child) and the emulator. */
  resize(cols: number, rows: number): void {
    this.proc.resize(cols, rows);
    this.term.resize(cols, rows);
  }

  /** Drain the emulator's async write buffer so a grid read is settled. */
  private settle(): Promise<void> {
    return new Promise<void>((resolve) => this.term.write("", resolve));
  }

  /** The visible viewport as right-trimmed lines (exactly `rows` entries). */
  viewport(): string[] {
    const buffer = this.term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < this.rows; y += 1) {
      const line = buffer.getLine(buffer.baseY + y);
      lines.push(line ? line.translateToString(true) : "");
    }
    return lines;
  }

  /** The viewport joined by newlines (convenience for substring asserts). */
  screen(): string {
    return this.viewport().join("\n");
  }

  /** The current screen with volatile cells redacted (deterministic). */
  snapshot(options: SnapshotOptions = {}): string {
    return normalizeScreen(this.screen(), options.redact ?? []);
  }

  /** The full raw byte log the child has emitted (a failure artifact). */
  bytes(): string {
    return this.log;
  }

  /** Whether the child process has exited. */
  get hasExited(): boolean {
    return this.exitCode !== undefined;
  }

  /** Resolves with the child's exit code. */
  get exited(): Promise<number> {
    return this.exitPromise;
  }

  /** Poll the settled screen until `predicate` holds, else throw on timeout. */
  async waitFor(predicate: (screen: string) => boolean, options: WaitOptions = {}): Promise<void> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const intervalMs = options.intervalMs ?? DEFAULT_WAIT_INTERVAL_MS;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await this.settle();
      const screen = this.screen();
      if (predicate(screen)) return;
      if (Date.now() > deadline) {
        const label = options.message ?? "screen predicate";
        throw new Error(
          `waitFor timed out after ${timeoutMs}ms waiting for ${label}.\n` +
            `--- last screen ---\n${screen}\n--- end ---`,
        );
      }
      if (this.hasExited) {
        throw new Error(
          `child exited (code ${this.exitCode}) while waiting for ${options.message ?? "screen predicate"}`,
        );
      }
      await delay(intervalMs);
    }
  }

  /** Wait until `substring` appears anywhere on the settled screen. */
  waitForText(substring: string, options: WaitOptions = {}): Promise<void> {
    return this.waitFor((screen) => screen.includes(substring), {
      message: JSON.stringify(substring),
      ...options,
    });
  }

  /** Kill the child, escalating to SIGKILL if it does not exit within the grace. */
  async dispose(): Promise<void> {
    if (this.exitCode !== undefined) return;
    try {
      this.proc.kill();
    } catch {
      // Already gone — nothing to signal.
    }
    const settled = await Promise.race([
      this.exitPromise.then(() => true),
      delay(DISPOSE_GRACE_MS).then(() => false),
    ]);
    if (!settled && this.exitCode === undefined) {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        // Process vanished between the grace check and the signal.
      }
    }
  }
}
