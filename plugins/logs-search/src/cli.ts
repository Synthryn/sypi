import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";

/** A refusal before anything ran; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

/** Plugin processes get no inherited environment, so PATH is usually absent: where the programs usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".rd/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/Applications/Docker.app/Contents/Resources/bin",
];
/** Variables that say which engine to reach; handed on only when the runtime itself had them. */
const ENGINE_VARIABLES = [
  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "DOCKER_CONTEXT",
  "CONTAINER_HOST",
  "XDG_RUNTIME_DIR",
];

const searchPath = (config: Configuration): string[] =>
  [...config.path, ...(process.env["PATH"] ?? "").split(delimiter), ...DEFAULT_PATH].filter(
    Boolean,
  );

export function cliEnv(config: Configuration): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(
    ENGINE_VARIABLES.flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]]],
    ),
  );
  return {
    ...kept,
    PATH: searchPath(config).join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    TERM: "dumb",
  };
}

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The full path of a program found in the settings' folders, `PATH` or the usual folders. */
export function findProgram(name: string, config: Configuration): string | undefined {
  for (const dir of searchPath(config)) {
    const program = join(dir, name);
    if (executable(program)) return program;
  }
  return undefined;
}

export const need = (name: string, config: Configuration): string => {
  const found = findProgram(name, config);
  if (!found)
    throw new Refusal(
      `${name} was not found. Install it, or set \`path\` in the plugin settings to its folder.`,
    );
  return found;
};

/** The command as a person would type it (program by its name; arguments quoted when needed). */
export const display = (argv: readonly string[]): string =>
  argv
    .map((part, at) =>
      at === 0 ? basename(part) : /^[\w@%+=:,./{}-]+$/u.test(part) ? part : JSON.stringify(part),
    )
    .join(" ");

export interface Outcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}

/** Signals the program and whatever it started, as one group. */
export function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    child.kill(signal);
  }
}

/** The text of a stream: terminal escapes removed, a cut multi-byte start dropped. */
export const clean = (bytes: Buffer): string =>
  stripVTControlCharacters(bytes.toString("utf8")).replace(/^\uFFFD+/u, "");

/** Runs `argv` without a shell in `cwd`; stderr joins stdout (a log read wants both) and the end is kept. */
export function exec(
  argv: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    maxBytes: number;
    signal?: AbortSignal | undefined;
  },
): Promise<Outcome> {
  const { promise, resolve: done } = Promise.withResolvers<Outcome>();
  const [program = "", ...rest] = argv;
  let kept = Buffer.alloc(0);
  let truncated = false;
  let timedOut = false;
  const child = spawn(program, rest, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const keep = (chunk: Buffer) => {
    const joined = Buffer.concat([kept, chunk]);
    if (joined.length > options.maxBytes) truncated = true;
    kept = joined.subarray(-options.maxBytes);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const kill = () => killGroup(child, "SIGTERM");
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", kill, { once: true });
  const finish = (code: number | null, extra = "") => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    done({
      code,
      stdout: extra === "" ? clean(kept) : extra,
      stderr: extra,
      truncated,
      timedOut,
      aborted: options.signal?.aborted === true,
    });
  };
  child.once("error", (error: NodeJS.ErrnoException) =>
    finish(
      null,
      error.code === "ENOENT" ? `${basename(program)}: command not found` : error.message,
    ),
  );
  child.once("close", (code) => finish(code));
  return promise;
}

const UNITS: Readonly<Record<string, number>> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/** The moment a `since` names: a duration back from `now` (30m, 2h, 1d) or a date. */
export function sinceOf(text: string, now: number): number {
  const duration = /^(\d+)\s*([smhdw])$/u.exec(text.trim());
  if (duration) return now - Number(duration[1]) * (UNITS[duration[2] ?? "s"] ?? 1000);
  const at = Date.parse(text);
  if (Number.isNaN(at))
    throw new Refusal(`since "${text}" is not a duration (30m, 2h, 1d) or a date`);
  return at;
}
