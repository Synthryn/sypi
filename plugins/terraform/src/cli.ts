import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";

/** A refusal before anything ran; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

export interface Program {
  readonly name: string;
  readonly file: string;
}

/** Plugin processes may get no PATH: where the programs usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".tfenv/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

const searchPath = (config: Configuration): string[] =>
  [...config.path, ...(process.env["PATH"] ?? "").split(delimiter), ...DEFAULT_PATH].filter(
    Boolean,
  );

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export function findProgram(config: Configuration): Program {
  if (isAbsolute(config.binary)) {
    if (executable(config.binary)) return { name: basename(config.binary), file: config.binary };
    throw new Refusal(`${config.binary} is not an executable file.`);
  }
  const wanted = config.binary === "auto" ? ["terraform", "tofu"] : [config.binary];
  for (const name of wanted)
    for (const dir of searchPath(config)) {
      const file = join(dir, name);
      if (executable(file)) return { name, file };
    }
  throw new Refusal(
    config.binary === "auto"
      ? "Neither terraform nor tofu was found. Install one, or set `path` in the plugin settings to its folder."
      : `${config.binary} was not found. Install it, set \`path\` to its folder, or set binary to auto.`,
  );
}

/** The runtime variables the user chose to pass on (host value environmentPassthrough). */
function passedEnvironment(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(process.env["SYPI_PLUGIN_ENVIRONMENT"] ?? "{}");
    return typeof value === "object" && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
}

/** What the program runs with: PATH, HOME, the passed variables, and automation switches. */
export function cliEnv(config: Configuration, workspace: string | undefined): NodeJS.ProcessEnv {
  const passed = Object.entries(passedEnvironment()).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" &&
      !entry[0].startsWith("TF_CLI_ARGS") &&
      entry[0] !== "TF_WORKSPACE",
  );
  return {
    ...Object.fromEntries(passed),
    PATH: searchPath(config).join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    TERM: "dumb",
    TF_IN_AUTOMATION: "1",
    TF_INPUT: "0",
    CHECKPOINT_DISABLE: "1",
    ...(workspace === undefined ? {} : { TF_WORKSPACE: workspace }),
  };
}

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

interface ExecOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  /** The most of each stream kept (its end; with `head`, its start, as JSON needs). */
  readonly maxBytes: number;
  readonly head?: boolean;
  readonly signal?: AbortSignal | undefined;
}

/** Runs `argv` without a shell to the end (or the timeout or the signal, which interrupt it). */
export function exec(argv: readonly string[], options: ExecOptions): Promise<Outcome> {
  const { promise, resolve: done } = Promise.withResolvers<Outcome>();
  const [program = "", ...rest] = argv;
  const parts: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
  const sizes = { stdout: 0, stderr: 0 };
  let truncated = false;
  let timedOut = false;
  const child = spawn(program, rest, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const keep = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
    const piece = options.head
      ? chunk.subarray(0, Math.max(0, options.maxBytes - sizes[stream]))
      : chunk;
    if (piece.length < chunk.length) truncated = true;
    parts[stream].push(piece);
    sizes[stream] += piece.length;
    if (options.head) return;
    if (sizes[stream] > options.maxBytes) truncated = true;
    // Whole chunks that lie before the kept end go; the join below cuts the rest.
    while (
      parts[stream].length > 1 &&
      sizes[stream] - (parts[stream][0]?.length ?? 0) >= options.maxBytes
    )
      sizes[stream] -= parts[stream].shift()?.length ?? 0;
  };
  const text = (stream: "stdout" | "stderr") => {
    const joined = Buffer.concat(parts[stream]);
    return clean(options.head ? joined : joined.subarray(-options.maxBytes));
  };
  child.stdout.on("data", keep("stdout"));
  child.stderr.on("data", keep("stderr"));
  const stop = () => killGroup(child, "SIGINT");
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", stop, { once: true });
  const finish = (code: number | null) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", stop);
    done({
      code,
      stdout: text("stdout"),
      stderr: text("stderr"),
      truncated,
      timedOut,
      aborted: options.signal?.aborted === true,
    });
  };
  child.once("error", (error: NodeJS.ErrnoException) => {
    parts.stderr = [
      Buffer.from(
        error.code === "ENOENT" ? `${basename(program)}: command not found` : error.message,
      ),
    ];
    finish(null);
  });
  child.once("close", finish);
  return promise;
}

/** A directory inside the workspace (links followed), relative to it ("." for the workspace itself). */
export function insideDir(workspace: string, given: string): string {
  if (given.includes("\0") || given.startsWith("-")) throw new Refusal("dir is not a valid path");
  const root = realpathSync(workspace);
  let real: string;
  try {
    real = realpathSync(resolve(root, given));
  } catch {
    throw new Refusal(`The directory "${given}" does not exist in the workspace.`);
  }
  const back = relative(root, real);
  if (isAbsolute(back) || back === ".." || back.startsWith(`..${sep}`))
    throw new Refusal(`The directory "${given}" is outside the workspace.`);
  if (!statSync(real).isDirectory()) throw new Refusal(`"${given}" is not a directory.`);
  return back === "" ? "." : back.split(sep).join("/");
}
