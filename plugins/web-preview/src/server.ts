import { spawn, type ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { stripVTControlCharacters } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { Refusal } from "./detect.ts";

export type Phase = "stopped" | "starting" | "ready" | "failed";
export type Ending = "exited" | "failed" | "cancelled";

/** What the server tells whoever watches it (the Jobs tray feed). */
export interface Hooks {
  readonly output: (text: string) => void;
  readonly end: (status: Ending, code: number | null) => void;
}

export interface Start {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** A port the person set, or the command names; the server's own output overrides a hint. */
  readonly port: number | undefined;
  readonly fixedPort: boolean;
  readonly waitMs: number;
  readonly signal: AbortSignal;
  readonly hooks: Hooks;
}

/** Lines kept, whatever the panel shows. */
const KEEP = 200;
const POLL_MS = 250;
const GRACE_MS = 2000;
const URL_PORT = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})/u;
const ERROR_LINE = /\b(?:error|err!|failed|exception|eaddrinuse|cannot find|not found)\b/iu;

/** Whether something accepts connections on this local port. */
export function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "localhost", port });
    const done = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function killGroup(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    // A negative pid is the whole process group, so what the script started stops with it.
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/** The project's dev server: one child, its recent log, and the port it listens on. */
export class DevServer {
  phase: Phase = "stopped";
  label = "";
  port: number | undefined;
  exitCode: number | null = null;
  readonly lines: string[] = [];
  readonly errors: string[] = [];
  private child: ChildProcess | undefined;
  private stopping = false;
  private partial = "";
  private exited: Promise<void> = Promise.resolve();

  get url(): string | undefined {
    return this.phase === "ready" && this.port !== undefined
      ? `http://localhost:${this.port}`
      : undefined;
  }

  get running(): boolean {
    return this.child !== undefined;
  }

  /** Starts the child and waits until its port accepts connections; stops it again if that fails. */
  async start(label: string, options: Start): Promise<void> {
    if (this.child) throw new Refusal("The dev server is already running.");
    Object.assign(this, { phase: "starting", label, exitCode: null, port: options.port });
    this.lines.length = 0;
    this.errors.length = 0;
    this.stopping = false;
    this.partial = "";
    const [program = "", ...rest] = options.argv;
    const child = spawn(program, rest, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    this.child = child;
    let missing: string | undefined;
    this.exited = new Promise((resolve) => {
      child.once("error", (error: NodeJS.ErrnoException) => {
        missing = error.code === "ENOENT" ? program : error.message;
      });
      child.once("close", (code) => {
        if (this.partial !== "") this.line(this.partial, options);
        this.partial = "";
        this.child = undefined;
        this.exitCode = code;
        const ending: Ending = this.stopping ? "cancelled" : code === 0 ? "exited" : "failed";
        this.phase = this.stopping || code === 0 ? "stopped" : "failed";
        options.hooks.end(ending, code);
        resolve();
      });
    });
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (bytes: Buffer) => this.take(bytes.toString("utf8"), options));
    const budget = Date.now() + options.waitMs;
    const onAbort = () => void this.stop();
    options.signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        if (options.signal.aborted) throw new Refusal("Cancelled.");
        if (!this.child)
          throw new Refusal(
            missing !== undefined
              ? `${missing} is not installed or not on PATH.`
              : `The server ended (exit ${this.exitCode ?? "?"}) before it listened.${this.tail()}`,
          );
        if (this.port !== undefined && (await listening(this.port))) {
          this.phase = "ready";
          return;
        }
        if (Date.now() > budget) {
          await this.stop();
          this.phase = "failed";
          throw new Refusal(
            `The server did not listen within ${Math.round(options.waitMs / 1000)} seconds${
              this.port === undefined ? " (no port found: set the port setting)" : ""
            }.${this.tail()}`,
          );
        }
        await delay(POLL_MS);
      }
    } finally {
      options.signal.removeEventListener("abort", onAbort);
    }
  }

  /** The last error line, or last log line, to explain a failed start. */
  private tail(): string {
    const last = this.errors.at(-1) ?? this.lines.at(-1);
    return last === undefined ? "" : ` Last output: ${last.slice(0, 200)}`;
  }

  private take(chunk: string, options: Start) {
    options.hooks.output(chunk);
    const parts = (this.partial + chunk).split(/\r?\n/u);
    this.partial = parts.pop() ?? "";
    for (const text of parts) this.line(text, options);
  }

  private line(raw: string, options: Start) {
    const text = stripVTControlCharacters(raw).trim();
    if (text === "") return;
    this.lines.push(text.slice(0, 500));
    if (this.lines.length > KEEP) this.lines.shift();
    if (ERROR_LINE.test(text)) {
      this.errors.push(text.slice(0, 500));
      if (this.errors.length > KEEP) this.errors.shift();
    }
    const found = Number(URL_PORT.exec(text)?.[1]);
    if (!options.fixedPort && Number.isInteger(found) && found < 65536) this.port = found;
  }

  /** Ends the server and its children; resolves once the process is gone. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    killGroup(child, "SIGTERM");
    const forced = setTimeout(() => killGroup(child, "SIGKILL"), GRACE_MS);
    await this.exited;
    clearTimeout(forced);
  }

  /** For a process that is exiting: asks the group to end and does not wait. */
  killNow(): void {
    if (this.child) {
      this.stopping = true;
      killGroup(this.child, "SIGKILL");
    }
  }
}
