import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), ".cargo/bin"),
  join(homedir(), "go/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

/** The environment a command gets: a fixed one, so the runtime's own variables and credentials are not handed on. */
export function commandEnv(
  config: Configuration,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [...config.path, dirname(process.execPath), process.env["PATH"], ...DEFAULT_PATH]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    CI: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
    ...extra,
  };
}

export interface Outcome {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
  /** The program is not installed. */
  readonly missing: boolean;
  /** The command was stopped by `stop` (not by its timeout). */
  readonly stopped: boolean;
  /** The text of a spawn failure other than a missing program. */
  readonly error: string;
}

export interface Launched {
  readonly done: Promise<Outcome>;
  /** Asks the whole process group to end, killing it after a grace period. */
  stop(): void;
}

const GRACE_MS = 2000;

/** The text of a captured stream: terminal escapes removed, a cut multi-byte start dropped. */
export const clean = (bytes: Buffer): string =>
  stripVTControlCharacters(bytes.toString("utf8")).replace(/^\uFFFD+/u, "");

/**
 * Runs `argv` (no shell) in `cwd`. Output keeps its last `cap` bytes per stream; `onData` sees every
 * chunk as it arrives. The command ends by itself, by `stop`, or after `timeoutMs`.
 */
export function launch(
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly timeoutMs: number;
    readonly cap: number;
    readonly onData?: (text: string) => void;
  },
): Launched {
  const [program = "", ...rest] = argv;
  const child = spawn(program, rest, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const kept = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  let truncated = false;
  let timedOut = false;
  let stopped = false;
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      // A negative pid is the whole process group, so what a package manager started stops with it.
      process.kill(process.platform === "win32" ? child.pid : -child.pid, name);
    } catch {
      child.kill(name);
    }
  };
  const end = () => {
    signal("SIGTERM");
    setTimeout(() => signal("SIGKILL"), GRACE_MS).unref();
  };
  const keep = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
    const joined = Buffer.concat([kept[stream], chunk]);
    if (joined.length > options.cap) truncated = true;
    kept[stream] = joined.subarray(-options.cap);
    options.onData?.(clean(chunk));
  };
  child.stdout.on("data", keep("stdout"));
  child.stderr.on("data", keep("stderr"));
  const timer = setTimeout(() => {
    timedOut = true;
    end();
  }, options.timeoutMs);
  const { promise: done, resolve } = Promise.withResolvers<Outcome>();
  const finish = (code: number | null, why: string | null, error = "", missing = false) => {
    clearTimeout(timer);
    resolve({
      code,
      signal: why,
      stdout: clean(kept.stdout),
      stderr: clean(kept.stderr),
      truncated,
      timedOut,
      missing,
      stopped,
      error,
    });
  };
  child.once("error", (failure: NodeJS.ErrnoException) =>
    finish(null, null, failure.code === "ENOENT" ? "" : failure.message, failure.code === "ENOENT"),
  );
  child.once("close", (code, why) => finish(code, why));
  return {
    done,
    stop: () => {
      stopped = true;
      end();
    },
  };
}
