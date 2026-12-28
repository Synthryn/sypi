import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";

/** Plugin processes get no inherited environment, so PATH is usually absent: where the programs usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
];

/** Not the project's own programs: a relative entry, or a `node_modules` folder inside the workspace. */
const outsideProject = (dir: string, root: string): boolean => {
  if (!isAbsolute(dir)) return false;
  const inner = relative(root, dir);
  return inner.startsWith(`..${sep}`) || !inner.split(sep).includes("node_modules");
};

// The plugin cannot ask whether the workspace is trusted, so nothing is taken from it unasked;
// only the person's own `path` setting and a `command` written as a path reach into it.
const searchPath = (config: Configuration, root: string): string[] => [
  ...config.path,
  ...[...(process.env["PATH"] ?? "").split(delimiter), ...DEFAULT_PATH].filter((dir) =>
    outsideProject(dir, root),
  ),
];

/** The fixed environment of a program the plugin starts: no credentials unless `passEnv` names them. */
export function programEnv(config: Configuration, root: string): NodeJS.ProcessEnv {
  // The plugin process has a filtered environment: the host hands over the named variables apart.
  const source: NodeJS.ProcessEnv = {
    ...process.env,
    ...(JSON.parse(process.env["SYPI_PLUGIN_ENVIRONMENT"] ?? "{}") as Record<string, string>),
  };
  const passed = Object.fromEntries(
    config.passEnv.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]])),
  );
  const tmp = process.env["TMPDIR"];
  return {
    ...passed,
    PATH: searchPath(config, root).join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    TERM: "dumb",
    CI: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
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

/** The full path of a program: as given when it has a slash (relative to `root`), else found on the search path. */
export function findProgram(name: string, config: Configuration, root: string): string | undefined {
  if (name.includes("/")) {
    const path = isAbsolute(name) ? name : resolve(root, name);
    return executable(path) ? path : undefined;
  }
  for (const dir of searchPath(config, root)) {
    const program = join(dir, name);
    if (executable(program)) return program;
  }
  return undefined;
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

export const clean = (bytes: Buffer): string => stripVTControlCharacters(bytes.toString("utf8"));

export interface Outcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** Runs `argv` without a shell; stdout stops growing at `maxBytes`, stderr keeps its last 2000 characters. */
export function exec(
  argv: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; maxBytes: number },
): Promise<Outcome> {
  const { promise, resolve: done } = Promise.withResolvers<Outcome>();
  const [program = "", ...rest] = argv;
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let size = 0;
  let timedOut = false;
  const child = spawn(program, rest, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stdout.on("data", (chunk: Buffer) => {
    if ((size += chunk.length) <= options.maxBytes) out.push(chunk);
  });
  child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup(child, "SIGKILL");
  }, options.timeoutMs);
  const finish = (code: number | null, extra = "") => {
    clearTimeout(timer);
    done({
      code,
      stdout: clean(Buffer.concat(out)),
      stderr: extra === "" ? clean(Buffer.concat(err)).slice(-2000) : extra,
      timedOut,
    });
  };
  child.once("error", (error) => finish(null, error.message));
  child.once("close", (code) => finish(code));
  return promise;
}
