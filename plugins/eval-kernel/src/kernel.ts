import { spawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { MARK, NODE_DRIVER, PYTHON_DRIVER } from "./drivers.ts";

export type Language = "python" | "javascript";
export const LANGUAGES: readonly Language[] = ["python", "javascript"];

export type Display =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "table";
      readonly columns: string[];
      readonly rows: string[][];
      readonly total: number;
    }
  | { readonly kind: "image"; readonly data: string };

export interface Launch {
  readonly command: string;
  readonly env: Record<string, string>;
  readonly cwd: string;
}
export interface RunOptions {
  readonly code: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly maxRows: number;
  readonly maxColumns: number;
  readonly launch: Launch;
  readonly idleMs: number;
  /** What the cell may call out to; absent: every call from the cell fails. */
  readonly bridge?: Bridge | undefined;
  readonly signal?: AbortSignal | undefined;
}
/** The calls a cell may make to the host: `ops` are the names that work, `handle` answers one. */
export interface Bridge {
  readonly ops: readonly string[];
  handle(op: string, args: unknown, signal: AbortSignal): Promise<unknown>;
  /** Resolves once every call the cell started has ended, cancelled ones included. */
  settled(): Promise<void>;
}
export interface CellResult {
  readonly cell: number;
  /** The cell ran to its end without raising. */
  readonly ok: boolean;
  /** The traceback, or why the kernel ended; empty when `ok`. */
  readonly error: string;
  readonly displays: Display[];
  readonly stdout: string;
  readonly stderr: string;
  /** Bytes of stdout and of stderr that did not fit the cap. */
  readonly dropped: number;
  readonly durationMs: number;
  readonly timedOut: boolean;
  /** The kernel ended during the cell: every variable is gone. */
  readonly killed: boolean;
  /** Why the kernel this cell ran in is a fresh one, when an earlier kernel was lost. */
  readonly restartedBecause: string | undefined;
  readonly version: string;
}
export interface Status {
  readonly language: Language;
  readonly state: "off" | "idle" | "busy";
  readonly version: string;
  readonly pid: number | undefined;
  readonly startedAt: number | undefined;
  readonly cells: number;
  readonly lastMs: number | undefined;
  readonly lastAt: number | undefined;
}

/** The kernel could not start (no interpreter, or it died before it was ready). */
export class StartFailure extends Error {}

const MAX_MESSAGE = 32 * 1024 * 1024;
const START_MS = 15000;
const SENTINEL_GRACE_MS = 2000;
const INTERRUPT_GRACE_MS = 3000;

/** Drops end markers that arrived late (a cell gave up waiting for them). */
function stripMarks(text: string): string {
  if (!text.includes(MARK)) return text;
  const [first = "", ...rest] = text.split(MARK);
  return first + rest.map((part) => part.replace(/^\d+\n/u, "")).join("");
}

interface Stream {
  text: string;
  bytes: number;
  dropped: number;
  /** Text held back because it may be the start of an end marker. */
  pending: string;
  seen: boolean;
}
const stream = (): Stream => ({
  text: "",
  bytes: 0,
  dropped: 0,
  pending: "",
  seen: false,
});

interface Message {
  readonly id?: number | undefined;
  readonly ready?: boolean | undefined;
  readonly version?: string | undefined;
  readonly error?: string | undefined;
  readonly displays?: Display[] | undefined;
  readonly ms?: number | undefined;
  /** A bridge call the running cell is waiting on. */
  readonly call?: number | undefined;
  readonly op?: string | undefined;
  readonly args?: unknown;
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const toDisplay = (value: unknown): Display | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const kind: unknown = Reflect.get(value, "kind");
  const text: unknown = Reflect.get(value, "text");
  const data: unknown = Reflect.get(value, "data");
  const columns: unknown = Reflect.get(value, "columns");
  const rows: unknown = Reflect.get(value, "rows");
  const total: unknown = Reflect.get(value, "total");
  if (kind === "text" && typeof text === "string") return { kind, text };
  if (kind === "image" && typeof data === "string") return { kind, data };
  if (
    kind === "table" &&
    isStrings(columns) &&
    Array.isArray(rows) &&
    rows.every(isStrings) &&
    typeof total === "number"
  )
    return { kind, columns, rows, total };
  return undefined;
};
/** One driver line with every field checked; undefined when it is not a message at all. */
function parseMessage(line: string): Message | undefined {
  const raw: unknown = JSON.parse(line);
  if (typeof raw !== "object" || raw === null) return undefined;
  const id: unknown = Reflect.get(raw, "id");
  const ready: unknown = Reflect.get(raw, "ready");
  const version: unknown = Reflect.get(raw, "version");
  const error: unknown = Reflect.get(raw, "error");
  const displays: unknown = Reflect.get(raw, "displays");
  const ms: unknown = Reflect.get(raw, "ms");
  const call: unknown = Reflect.get(raw, "call");
  const op: unknown = Reflect.get(raw, "op");
  return {
    call: typeof call === "number" ? call : undefined,
    op: typeof op === "string" ? op : undefined,
    args: Reflect.get(raw, "args"),
    id: typeof id === "number" ? id : undefined,
    ready: typeof ready === "boolean" ? ready : undefined,
    version: typeof version === "string" ? version : undefined,
    error: typeof error === "string" ? error : undefined,
    displays: Array.isArray(displays)
      ? displays.flatMap((item: unknown) => toDisplay(item) ?? [])
      : undefined,
    ms: typeof ms === "number" ? ms : undefined,
  };
}

const driverArgs = (language: Language): string[] =>
  language === "python" ? ["-X", "utf8", "-c", PYTHON_DRIVER] : ["-e", NODE_DRIVER];

/** One interpreter process that keeps its variables between cells. Cells run one at a time. */
export class Kernel {
  private child: ChildProcess | undefined;
  private channel: Socket | undefined;
  private version = "";
  private startedAt: number | undefined;
  private cells = 0;
  private lastMs: number | undefined;
  private lastAt: number | undefined;
  private busy = false;
  private queue: Promise<unknown> = Promise.resolve();
  /** Why the last kernel ended, as a sentence; empty after a reset, undefined while one runs. */
  private lostBecause: string | undefined;
  private idle: NodeJS.Timeout | undefined;
  private out = stream();
  private err = stream();
  private maxBytes = 16000;
  private expect: string | undefined;
  private message: ((message: Message) => void) | undefined;
  private lines = "";

  constructor(readonly language: Language) {}

  status(): Status {
    return {
      language: this.language,
      state: this.child === undefined ? "off" : this.busy ? "busy" : "idle",
      version: this.version,
      pid: this.child?.pid,
      startedAt: this.startedAt,
      cells: this.cells,
      lastMs: this.lastMs,
      lastAt: this.lastAt,
    };
  }

  /** Runs one cell, after the cells already waiting. */
  run(options: RunOptions): Promise<CellResult> {
    const next = this.queue.then(() => this.execute(options));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Ends the process at once, for a plugin that is exiting. */
  kill(): void {
    this.child?.kill("SIGKILL");
  }

  /** Ends the kernel and discards its variables; the next cell starts a fresh one. */
  async stop(because = ""): Promise<boolean> {
    const child = this.child;
    if (!child) return false;
    this.lostBecause = because;
    await this.terminate(child);
    return true;
  }

  private async terminate(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    const forced = setTimeout(() => child.kill("SIGKILL"), 1000);
    await exited;
    clearTimeout(forced);
  }

  private async start(launch: Launch): Promise<void> {
    const child = spawn(launch.command, driverArgs(this.language), {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    const channel = child.stdio[3] as Socket;
    this.child = child;
    this.channel = channel;
    this.lines = "";
    this.out = stream();
    this.err = stream();
    let stderrTail = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => this.take(this.out, chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-1000);
      this.take(this.err, chunk);
    });
    channel.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk, child));
    channel.on("error", () => undefined);
    child.on("exit", () => {
      if (this.child === child) {
        this.child = undefined;
        this.channel = undefined;
        this.startedAt = undefined;
      }
      clearTimeout(this.idle);
      this.lostBecause ??= "The previous kernel ended unexpectedly.";
      this.message?.({ error: "ended" });
    });
    const ready = await new Promise<Message>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.message = undefined;
        reject(new StartFailure(`${this.language} did not become ready in ${START_MS / 1000} s`));
      }, START_MS);
      this.message = (message) => {
        clearTimeout(timer);
        this.message = undefined;
        if (message.ready) resolve(message);
        else reject(new StartFailure(`${this.language} exited before it was ready`));
      };
      child.once("error", (error) => {
        clearTimeout(timer);
        this.message = undefined;
        reject(new StartFailure(`Cannot start ${launch.command}: ${error.message}`));
      });
    }).catch(async (error: unknown) => {
      await this.terminate(child);
      const detail = stderrTail.trim();
      throw error instanceof StartFailure && detail !== ""
        ? new StartFailure(`${error.message}: ${detail.split("\n").at(-1)}`)
        : error;
    });
    this.version = ready.version ?? "";
    this.startedAt = Date.now();
    this.cells = 0;
  }

  /** Splits what arrives on the control channel into messages. */
  private receive(chunk: string, child: ChildProcess): void {
    this.lines += chunk;
    if (this.lines.length > MAX_MESSAGE) {
      this.lines = "";
      child.kill("SIGKILL");
      return;
    }
    let at: number;
    while ((at = this.lines.indexOf("\n")) >= 0) {
      const line = this.lines.slice(0, at);
      this.lines = this.lines.slice(at + 1);
      try {
        const message = parseMessage(line);
        if (message) this.message?.(message);
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }
  }

  /** Keeps what a stream printed, up to the cap, and notes when its end marker arrives. */
  private take(target: Stream, chunk: string): void {
    target.pending += chunk;
    const marker = this.expect;
    if (marker !== undefined) {
      const at = target.pending.indexOf(marker);
      if (at >= 0) {
        this.add(target, target.pending.slice(0, at));
        target.pending = target.pending.slice(at + marker.length);
        target.seen = true;
        this.message?.({ id: -1 });
        return;
      }
    }
    // The tail may be the start of a marker whose rest has not arrived.
    const hold = target.pending.lastIndexOf("\u0000");
    const tail = hold < 0 ? "" : target.pending.slice(hold);
    const partial = tail !== "" && (MARK.startsWith(tail) || tail.startsWith(MARK));
    const keep = partial ? hold : target.pending.length;
    this.add(target, target.pending.slice(0, keep));
    target.pending = target.pending.slice(keep);
  }

  private add(target: Stream, text: string): void {
    const clean = stripMarks(text);
    const room = this.maxBytes - target.bytes;
    const size = Buffer.byteLength(clean);
    if (size <= room) {
      target.text += clean;
      target.bytes += size;
      return;
    }
    const head = room > 0 ? Buffer.from(clean).subarray(0, room).toString("utf8") : "";
    target.text += head;
    target.bytes = this.maxBytes;
    target.dropped += size - Buffer.byteLength(head);
  }

  private async execute(options: RunOptions): Promise<CellResult> {
    if (options.signal?.aborted) throw new Error("Cancelled");
    clearTimeout(this.idle);
    const restartedBecause = this.child === undefined ? this.lostBecause || undefined : undefined;
    if (this.child === undefined) {
      this.lostBecause = undefined;
      await this.start(options.launch);
    }
    const child = this.child as ChildProcess;
    const channel = this.channel as Socket;
    const id = ++this.cells;
    this.maxBytes = options.maxOutputBytes;
    this.expect = `${MARK}${id}\n`;
    this.busy = true;
    const began = Date.now();
    // Callbacks below set these; holding them in one object keeps their types from narrowing.
    const flags: {
      timedOut: boolean;
      cancelled: boolean;
      done: Message | undefined;
    } = {
      timedOut: false,
      cancelled: false,
      done: undefined,
    };
    const timers: {
      limit?: NodeJS.Timeout;
      escalation?: NodeJS.Timeout;
      grace?: NodeJS.Timeout;
    } = {};
    const calls = new AbortController();
    const answer = (message: Message) => {
      const call = message.call as number;
      const reply = (body: object) => {
        if (!channel.destroyed && channel.writable)
          channel.write(`${JSON.stringify({ reply: call, ...body })}\n`);
      };
      const bridge = options.bridge;
      if (!bridge || !bridge.ops.includes(message.op ?? ""))
        return reply({
          ok: false,
          error: `${message.op} is not available: bridges are off`,
        });
      void bridge.handle(message.op ?? "", message.args, calls.signal).then(
        (value) => reply({ ok: true, value }),
        (error: unknown) =>
          reply({
            ok: false,
            error: String(error instanceof Error ? error.message : error),
          }),
      );
    };
    const abort = () => {
      flags.cancelled = true;
      child.kill("SIGKILL");
    };
    const outcome = await new Promise<"done" | "ended">((resolve) => {
      this.message = (message) => {
        if (message.call !== undefined) return answer(message);
        if (message.id === id) flags.done = message;
        else if (message.error === "ended" && message.id === undefined) return resolve("ended");
        if (!flags.done) return;
        if (this.out.seen && this.err.seen) return resolve("done");
        // The cell reported back but a stream has not shown its end marker yet.
        timers.grace ??= setTimeout(() => resolve("done"), SENTINEL_GRACE_MS);
      };
      timers.limit = setTimeout(() => {
        flags.timedOut = true;
        if (this.language === "python") {
          child.kill("SIGINT");
          timers.escalation = setTimeout(() => child.kill("SIGKILL"), INTERRUPT_GRACE_MS);
        } else child.kill("SIGKILL");
      }, options.timeoutMs);
      options.signal?.addEventListener("abort", abort, { once: true });
      channel.write(
        `${JSON.stringify({ id, code: options.code, maxRows: options.maxRows, maxCols: options.maxColumns, bridges: options.bridge?.ops ?? [] })}\n`,
      );
    });
    calls.abort();
    for (const timer of Object.values(timers)) clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    this.message = undefined;
    this.expect = undefined;
    this.busy = false;
    const { done, timedOut, cancelled } = flags;
    const killed = outcome === "ended";
    const durationMs = done?.ms ?? Date.now() - began;
    this.lastMs = durationMs;
    this.lastAt = Date.now();
    const result: CellResult = {
      cell: id,
      ok: !killed && done !== undefined && (done.error ?? "") === "",
      error: killed
        ? cancelled
          ? "Cancelled; the kernel was stopped and its variables are gone."
          : timedOut
            ? `Timed out after ${Math.round(options.timeoutMs / 1000)} s; the kernel was stopped and its variables are gone.`
            : "The kernel process ended during the cell (it exited, crashed or ran out of memory); its variables are gone."
        : (done?.error ?? ""),
      displays: killed ? [] : (done?.displays ?? []),
      stdout: this.out.text,
      stderr: this.err.text,
      dropped: this.out.dropped + this.err.dropped,
      durationMs,
      timedOut,
      killed,
      restartedBecause,
      version: this.version,
    };
    this.out = stream();
    this.err = stream();
    if (killed) {
      this.lostBecause = result.error;
      await this.terminate(child);
    } else if (options.idleMs > 0) {
      this.idle = setTimeout(
        () =>
          void this.stop(
            `The previous kernel was stopped after ${options.idleMs / 60000} min idle.`,
          ),
        options.idleMs,
      );
      this.idle.unref();
    }
    return result;
  }
}
