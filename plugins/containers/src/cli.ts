import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration, RuntimeChoice } from "./config.ts";

/** A refusal before anything ran; it reaches the model as a result, not a failure. */
export class Refusal extends Error {}

export interface Runtime {
  readonly name: Exclude<RuntimeChoice, "auto">;
  readonly program: string;
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where clients usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".rd/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/Applications/Docker.app/Contents/Resources/bin",
];
/** Variables that say which engine to reach; handed on only when the runtime itself had them. */
const ENGINE_VARIABLES = [
  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
  "CONTAINER_HOST",
  "XDG_RUNTIME_DIR",
  "COMPOSE_PROJECT_NAME",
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

/** The client to use: the chosen one, or the first of docker, podman, nerdctl found. */
export function findRuntime(config: Configuration): Runtime {
  const wanted =
    config.runtime === "auto" ? (["docker", "podman", "nerdctl"] as const) : [config.runtime];
  for (const name of wanted)
    for (const dir of searchPath(config)) {
      const program = join(dir, name);
      if (executable(program)) return { name, program };
    }
  throw new Refusal(
    config.runtime === "auto"
      ? "No docker, podman or nerdctl was found. Install one, or set `path` in the plugin settings to its folder."
      : `${config.runtime} was not found. Install it, set \`path\` to its folder, or set runtime to auto.`,
  );
}

const SELECT: Readonly<Record<Runtime["name"], string>> = {
  docker: "--context",
  podman: "--connection",
  nerdctl: "--namespace",
};
/** The full argument list: program, the engine selection when one is set, then `args`. */
export const argvOf = (
  runtime: Runtime,
  config: Configuration,
  args: readonly string[],
): string[] => [
  runtime.program,
  ...(config.context === "" ? [] : [SELECT[runtime.name], config.context]),
  ...args,
];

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

/** Whether text is a single printable line (no control characters). */
export const oneLine = (value: string): boolean =>
  Array.from({ length: value.length }, (_, at) => value.charCodeAt(at)).every(
    (code) => code >= 32 && code !== 127,
  );

/** Signals the client and whatever it started (a wrapper script's children), as one group. */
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

/** Runs `argv` without a shell in the workspace; output keeps its last `maxBytes`. */
export function exec(
  argv: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    maxBytes: number;
    signal?: AbortSignal | undefined;
    /** Whether stderr joins stdout in one stream, as a log read wants. */
    merge?: boolean;
  },
): Promise<Outcome> {
  const { promise, resolve: done } = Promise.withResolvers<Outcome>();
  const [program = "", ...rest] = argv;
  const out = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false };
  let timedOut = false;
  const child = spawn(program, rest, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const keep = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
    const joined = Buffer.concat([out[stream], chunk]);
    if (joined.length > options.maxBytes) out.truncated = true;
    out[stream] = joined.subarray(-options.maxBytes);
  };
  child.stdout.on("data", keep("stdout"));
  child.stderr.on("data", keep(options.merge ? "stdout" : "stderr"));
  const kill = () => killGroup(child, "SIGTERM");
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", kill, { once: true });
  const finish = (code: number | null) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", kill);
    done({
      code,
      stdout: clean(out.stdout),
      stderr: clean(out.stderr),
      truncated: out.truncated,
      timedOut,
      aborted: options.signal?.aborted === true,
    });
  };
  child.once("error", (error: NodeJS.ErrnoException) => {
    out.stderr = Buffer.from(
      error.code === "ENOENT" ? `${basename(program)}: command not found` : error.message,
    );
    finish(null);
  });
  child.once("close", finish);
  return promise;
}

/** A path the model or the settings named, kept inside the workspace (links followed); returns it relative. */
export function inside(workspace: string, given: string, what: string): string {
  if (given.includes("\0") || given.startsWith("-"))
    throw new Refusal(`${what} is not a valid path`);
  const full = resolve(workspace, given);
  const root = realpathSync(workspace);
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new Refusal(`${what} "${given}" does not exist in the workspace`);
  }
  const back = relative(root, real);
  if (isAbsolute(back) || back === ".." || back.startsWith(`..${sep}`))
    throw new Refusal(`${what} "${given}" is outside the workspace`);
  return back === "" ? "." : back.startsWith("-") ? `./${back}` : back;
}

const COMPOSE_NAMES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

/** The compose file a call uses: the one named, else the setting, else one at the workspace root. */
export function composeFile(workspace: string, config: Configuration, given?: string): string {
  const named = given ?? (config.composeFile === "" ? undefined : config.composeFile);
  if (named !== undefined) return inside(workspace, named, "The compose file");
  const found = COMPOSE_NAMES.find((name) => isFile(join(workspace, name)));
  if (!found)
    throw new Refusal(
      "No compose file in the workspace (compose.yaml, docker-compose.yml...). Name one with `file`.",
    );
  return found;
}
const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
export const hasCompose = (workspace: string, config: Configuration): boolean => {
  try {
    composeFile(workspace, config);
    return true;
  } catch {
    return false;
  }
};
