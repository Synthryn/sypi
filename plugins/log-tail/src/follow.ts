import { spawn, type ChildProcess } from "node:child_process";
import { unwatchFile, watch, watchFile, type FSWatcher, type Stats } from "node:fs";
import { open, stat, type FileHandle } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";

const CHUNK = 65536;
/** An unfinished line longer than this is passed on as it is. */
const CARRY = 65536;
/** Bytes read from the end of a file to find its first lines. */
const START_BYTES = 1_048_576;

/** Where followed text goes: whole lines, and remarks about the file itself (rotated, truncated). */
export interface Sink {
  line(text: string): void;
  note(text: string): void;
}

const unCr = (line: string) => line.replace(/\r$/u, "");

/** The complete lines in the last `maxBytes` of an open file, and the unfinished line after them. */
async function endOf(
  fh: FileHandle,
  size: number,
  maxBytes: number,
): Promise<{ lines: string[]; carry: string }> {
  const from = Math.max(0, size - maxBytes);
  const buffer = Buffer.alloc(size - from);
  for (let done = 0; done < buffer.length;) {
    const { bytesRead } = await fh.read(buffer, done, buffer.length - done, from + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  const parts = buffer.toString("utf8").split("\n");
  const carry = parts.pop() ?? "";
  // A start in the middle of the file begins in the middle of a line.
  if (from > 0) parts.shift();
  return { lines: parts.map(unCr), carry };
}

/** The complete lines in the last `maxBytes` of a file (the whole file when it is smaller). */
export async function readEnd(
  path: string,
  maxBytes: number,
): Promise<{ lines: string[]; truncated: boolean }> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const { lines, carry } = await endOf(fh, size, maxBytes);
    return { lines: carry === "" ? lines : [...lines, unCr(carry)], truncated: size > maxBytes };
  } finally {
    await fh.close();
  }
}

/**
 * Follows a file with change events, not a timer: the file's own watcher says when bytes arrive or the
 * file moves. New bytes are read as they arrive, a file replaced by a new one (rotation) is read from its
 * start after the old one is finished, and a file that got shorter (truncation) is read again from its
 * start. Only while the file is missing (a rotation in progress), or when the platform cannot watch it,
 * the file's status is polled (`pollMs`) until a watcher can be used again.
 *
 * shortcut: a file truncated and refilled past its old length between two events is not noticed; the
 * check is by size alone.
 */
export class FileFollower {
  private fh: FileHandle | undefined;
  private ino: number | bigint = 0;
  private offset = 0;
  private carry = "";
  private decoder = new StringDecoder("utf8");
  private watcher: FSWatcher | undefined;
  private polling = false;
  private busy = false;
  private again = false;
  private stopped = false;
  private readonly onPoll = () => this.poke();

  constructor(
    readonly path: string,
    private readonly sink: Sink,
    private readonly pollMs = 500,
  ) {}

  /** Emits the last `initial` lines, then follows. Throws when the file cannot be opened. */
  async start(initial: number): Promise<void> {
    const fh = await open(this.path, "r");
    this.fh = fh;
    const { size, ino } = await fh.stat();
    this.ino = ino;
    const { lines, carry } = await endOf(fh, size, START_BYTES);
    for (const line of initial === 0 ? [] : lines.slice(-initial)) this.sink.line(line);
    this.carry = carry;
    this.offset = size;
    this.attach();
    // `attach` looks once more after the watcher is registered with the system (the next loop turn).
  }

  stop(): void {
    this.stopped = true;
    this.watcher?.close();
    this.unpoll();
    const fh = this.fh;
    this.fh = undefined;
    void fh?.close().catch(() => undefined);
  }

  /** Watches the file at the path now; polls its status when that is not possible. */
  private attach(): void {
    this.watcher?.close();
    this.watcher = undefined;
    try {
      const watcher = watch(this.path, () => this.poke());
      watcher.on("error", () => {
        watcher.close();
        this.poll();
      });
      this.watcher = watcher;
      this.unpoll();
      // Writes before the registration took hold raise no event: one look after it has.
      setImmediate(() => this.poke());
    } catch {
      this.poll();
    }
  }

  private poll(): void {
    if (this.polling || this.stopped) return;
    this.polling = true;
    watchFile(this.path, { interval: this.pollMs, persistent: false }, this.onPoll);
  }

  private unpoll(): void {
    if (!this.polling) return;
    this.polling = false;
    unwatchFile(this.path, this.onPoll);
  }

  /** Events that arrive while a read is running ask for one more pass instead of a second reader. */
  private poke(): void {
    this.again = true;
    if (this.busy) return;
    this.busy = true;
    void this.run();
  }

  private async run(): Promise<void> {
    while (this.again && !this.stopped) {
      this.again = false;
      try {
        await this.step();
      } catch (error) {
        this.sink.note(`Reading ${this.path} failed: ${(error as Error).message}`);
      }
    }
    this.busy = false;
  }

  private async step(): Promise<void> {
    let current: Stats;
    try {
      current = await stat(this.path);
    } catch {
      // Moved away and not back yet: finish the old file, then wait for a new one.
      await this.drain();
      this.poll();
      return;
    }
    if (current.ino !== this.ino) {
      await this.drain();
      if (this.stopped) return;
      const next = await open(this.path, "r");
      void this.fh?.close().catch(() => undefined);
      if (this.carry !== "") this.sink.line(unCr(this.carry));
      this.fh = next;
      this.ino = current.ino;
      this.offset = 0;
      this.carry = "";
      this.decoder = new StringDecoder("utf8");
      this.sink.note("The file was replaced; reading the new one from its start.");
      this.attach();
    } else if (this.polling) this.attach();
    await this.drain();
  }

  /** Reads what the open file holds past the offset. */
  private async drain(): Promise<void> {
    const fh = this.fh;
    if (!fh) return;
    const { size } = await fh.stat();
    if (size < this.offset) {
      this.offset = 0;
      this.carry = "";
      this.decoder = new StringDecoder("utf8");
      this.sink.note("The file was truncated; reading it again from its start.");
    }
    const buffer = Buffer.alloc(CHUNK);
    while (this.offset < size && !this.stopped) {
      const { bytesRead } = await fh.read(buffer, 0, CHUNK, this.offset);
      if (bytesRead === 0) break;
      this.offset += bytesRead;
      const parts = (this.carry + this.decoder.write(buffer.subarray(0, bytesRead))).split("\n");
      this.carry = parts.pop() ?? "";
      for (const line of parts) this.sink.line(unCr(line));
      if (this.carry.length > CARRY) {
        this.sink.line(this.carry);
        this.carry = "";
      }
    }
  }
}

/** Follows a command's output (both streams) until it ends. */
export class CommandFollower {
  private readonly child: ChildProcess;
  private stopped = false;
  private timedOut = false;

  constructor(
    command: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    seconds: number,
    sink: Sink,
    ended: (status: "exited" | "failed" | "cancelled" | "timed_out", code: number | null) => void,
  ) {
    const child = spawn("/bin/sh", ["-c", command], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    this.child = child;
    let carry = "";
    const decoder = new StringDecoder("utf8");
    const feed = (chunk: Buffer) => {
      const parts = (carry + stripVTControlCharacters(decoder.write(chunk))).split("\n");
      carry = parts.pop() ?? "";
      for (const line of parts) sink.line(unCr(line));
      if (carry.length > CARRY) {
        sink.line(carry);
        carry = "";
      }
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    const limit = setTimeout(() => {
      this.timedOut = true;
      this.signal("SIGTERM");
    }, seconds * 1000);
    limit.unref();
    child.once("error", (error) => {
      sink.note(error.message);
      clearTimeout(limit);
      ended("failed", null);
    });
    child.once("close", (code) => {
      clearTimeout(limit);
      if (carry !== "") sink.line(unCr(carry));
      ended(this.timedOut ? "timed_out" : this.stopped ? "cancelled" : "exited", code);
    });
  }

  /** Signals the command and whatever it started, as one group. */
  private signal(signal: NodeJS.Signals): void {
    try {
      if (this.child.pid !== undefined) process.kill(-this.child.pid, signal);
      else this.child.kill(signal);
    } catch {
      this.child.kill(signal);
    }
  }

  stop(): void {
    this.stopped = true;
    this.signal("SIGTERM");
    setTimeout(() => this.signal("SIGKILL"), 2000).unref();
  }
}

const DEFAULT_PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

/** Plugin processes get no inherited environment: what a followed command needs, without colours. */
export const commandEnv = (): NodeJS.ProcessEnv => ({
  PATH: [process.env["PATH"], ...DEFAULT_PATH].filter(Boolean).join(":"),
  HOME: process.env["HOME"] ?? "",
  LANG: "C.UTF-8",
  NO_COLOR: "1",
  TERM: "dumb",
});
