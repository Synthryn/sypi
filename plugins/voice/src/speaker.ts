import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { Interrupt } from "./config.ts";
import { argvFor, DEFAULT_PATH, type Engine } from "./engine.ts";

export interface Utterance {
  readonly engine: Engine;
  readonly voice: string | undefined;
  readonly rate: number;
  readonly text: string;
}

export interface Status {
  readonly speaking: boolean;
  readonly queued: number;
  /** The text being spoken now, or the last one spoken. */
  readonly text: string | undefined;
  /** Why the last utterance failed, if it did. */
  readonly error: string | undefined;
}

type Spawn = (command: string, args: readonly string[], options: object) => ChildProcess;

/** What an engine needs to reach the user's audio session; the rest of the environment stays out. */
function environment(): Record<string, string> {
  const env: Record<string, string> = { PATH: DEFAULT_PATH };
  for (const key of [
    "HOME",
    "LANG",
    "LC_ALL",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "PULSE_SERVER",
  ]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const runtime = `/run/user/${process.getuid?.() ?? 0}`;
  if (env["XDG_RUNTIME_DIR"] === undefined && existsSync(runtime)) env["XDG_RUNTIME_DIR"] = runtime;
  return env;
}

/**
 * Runs one speech process at a time. Processes are children of this one, never detached: when the
 * plugin exits they are killed with it (`dispose`), and a stuck one is killed outright after a grace.
 */
export class Speaker {
  private current: { child: ChildProcess; utterance: Utterance } | undefined;
  private queue: Utterance[] = [];
  private last: string | undefined;
  private error: string | undefined;

  constructor(
    private readonly spawnProcess: Spawn = spawn,
    private readonly graceMs = 1000,
  ) {}

  get status(): Status {
    return {
      speaking: this.current !== undefined,
      queued: this.queue.length,
      text: this.current?.utterance.text ?? this.last,
      error: this.error,
    };
  }

  /** Starts speaking, or waits behind the current utterance; `replace` cuts the current one off. */
  speak(utterance: Utterance, interrupt: Interrupt): "started" | "queued" {
    this.error = undefined;
    if (this.current && interrupt === "queue") {
      this.queue.push(utterance);
      return "queued";
    }
    this.stop();
    this.start(utterance);
    return "started";
  }

  /** Cuts off the current utterance and drops the queue; whether anything was speaking. */
  stop(): boolean {
    const running = this.current;
    this.queue = [];
    this.current = undefined;
    if (!running) return false;
    this.kill(running.child);
    return true;
  }

  dispose(): void {
    this.stop();
  }

  private kill(child: ChildProcess): void {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, this.graceMs).unref();
  }

  private start(utterance: Utterance): void {
    const { argv, stdin } = argvFor(utterance.engine.kind, utterance);
    const child = this.spawnProcess(utterance.engine.path, argv, {
      env: environment(),
      stdio: ["pipe", "ignore", "pipe"],
    });
    const entry = { child, utterance };
    this.current = entry;
    this.last = utterance.text;
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 500) stderr += chunk.toString("utf8");
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin ?? "");
    const finish = (failure: string | undefined) => {
      // A process cut off by stop() or replaced by a newer one is no longer current: nothing to report.
      if (this.current !== entry) return;
      this.current = undefined;
      if (failure) this.error = failure;
      const next = this.queue.shift();
      if (next) this.start(next);
    };
    child.on("error", (cause) => finish(`${utterance.engine.path}: ${cause.message}`));
    child.on("close", (code) =>
      finish(code === 0 ? undefined : stderr.trim().slice(0, 300) || `exited with code ${code}`),
    );
  }
}
