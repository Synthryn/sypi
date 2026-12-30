import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Interrupt } from "./config.ts";
import { DEFAULT_PATH, stepsFor, type Engine, type Step } from "./engine.ts";

export interface Utterance {
  readonly engine: Engine;
  readonly voice: string | undefined;
  readonly rate: number;
  readonly text: string;
  /** The voice model path, for Piper and custom templates. */
  readonly model?: string | undefined;
}

export interface Status {
  readonly speaking: boolean;
  readonly queued: number;
  /** The text being spoken now, or the last one spoken. */
  readonly text: string | undefined;
  readonly error: string | undefined;
}

type Spawn = (command: string, args: readonly string[], options: object) => ChildProcess;

/** Why a program may have failed: set where SyPi runs this package in the command sandbox. */
export const sandboxNote = (): string => {
  const note = process.env["SYPI_PLUGIN_SANDBOX_NOTE"];
  return note === undefined ? "" : ` ${note}`;
};

/** What an engine needs to reach the user's audio session; the rest of the environment stays out. */
export function environment(): Record<string, string> {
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
  private current:
    | { child: ChildProcess | undefined; utterance: Utterance; folder?: string }
    | undefined;
  private queue: Utterance[] = [];
  private last: string | undefined;
  private error: string | undefined;
  /** Called when the queue ran dry (not when stop() cut it off). */
  onIdle: (() => void) | undefined;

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
    if (running.child) this.kill(running.child);
    if (running.folder) rmSync(running.folder, { recursive: true, force: true });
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
    // Piper writes a WAV in a private folder that goes away with the utterance.
    const folder =
      utterance.engine.kind === "piper" ? mkdtempSync(join(tmpdir(), "sypi-voice-")) : undefined;
    let steps: Step[];
    try {
      steps = stepsFor(utterance.engine, {
        ...utterance,
        ...(folder === undefined ? {} : { wav: join(folder, "speech.wav") }),
      });
    } catch (cause) {
      if (folder) rmSync(folder, { recursive: true, force: true });
      this.error = String(cause instanceof Error ? cause.message : cause);
      return;
    }
    const entry: NonNullable<typeof this.current> = {
      child: undefined,
      utterance,
      ...(folder === undefined ? {} : { folder }),
    };
    this.current = entry;
    this.last = utterance.text;
    const finish = (failure: string | undefined) => {
      // A process cut off by stop() or replaced by a newer one is no longer current: nothing to report.
      if (this.current !== entry) return;
      this.current = undefined;
      if (folder) rmSync(folder, { recursive: true, force: true });
      if (failure) this.error = failure;
      const next = this.queue.shift();
      if (next) this.start(next);
      else this.onIdle?.();
    };
    const run = (index: number) => {
      const step = steps[index];
      if (!step) return finish(undefined);
      const child = this.spawnProcess(step.path, step.argv, {
        env: environment(),
        stdio: ["pipe", "ignore", "pipe"],
      });
      entry.child = child;
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < 500) stderr += chunk.toString("utf8");
      });
      child.stdin?.on("error", () => {});
      child.stdin?.end(step.stdin ?? "");
      child.on("error", (cause) => finish(`${step.path}: ${cause.message}`));
      child.on("close", (code) => {
        if (this.current !== entry) return;
        if (code === 0) run(index + 1);
        else finish(`${stderr.trim().slice(0, 300) || `exited with code ${code}`}${sandboxNote()}`);
      });
    };
    run(0);
  }
}
