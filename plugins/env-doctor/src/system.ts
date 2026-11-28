import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";

export type Os = "macos" | "linux" | "windows";

export interface Outcome {
  /** The program is not installed. */
  readonly missing: boolean;
  readonly code: number | null;
  /** Standard output then standard error, escapes removed. */
  readonly output: string;
  readonly timedOut: boolean;
}

/** What the check needs from the machine; tests give it a fake. */
export interface System {
  readonly platform: Os;
  run(argv: readonly string[], cwd: string, timeoutMs: number): Promise<Outcome>;
  /** Whether a program (or version manager) is installed. */
  has(name: string): boolean;
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), ".volta/bin"),
  join(homedir(), ".cargo/bin"),
  join(homedir(), "go/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];
const CAP = 16 * 1024;

const osOf = (): Os =>
  process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

/** The environment a probe gets: a fixed one, so the runtime's own variables and credentials are not handed on. */
function environment(config: Configuration): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [...config.path, dirname(process.execPath), process.env["PATH"], ...DEFAULT_PATH]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    CI: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Version managers that are shell functions or folders, not programs. */
const FOLDERS: Readonly<Record<string, readonly string[]>> = {
  nvm: [process.env["NVM_DIR"] ?? join(homedir(), ".nvm")],
  sdkman: [process.env["SDKMAN_DIR"] ?? join(homedir(), ".sdkman")],
};

export function realSystem(config: Configuration): System {
  const env = environment(config);
  const dirs = (env["PATH"] ?? "").split(delimiter);
  const executable = (path: string) => {
    try {
      accessSync(path, constants.X_OK);
      return !isDirectory(path);
    } catch {
      return false;
    }
  };
  return {
    platform: osOf(),
    has: (name) =>
      (FOLDERS[name]?.some(isDirectory) ?? false) ||
      dirs.some((dir) => executable(join(dir, name)) || executable(join(dir, `${name}.exe`))),
    run: (argv, cwd, timeoutMs) => {
      const { promise, resolve } = Promise.withResolvers<Outcome>();
      const [program = "", ...rest] = argv;
      const chunks: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      const child = spawn(program, rest, {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: process.platform === "win32",
      });
      const keep = (chunk: Buffer) => {
        if (size >= CAP) return;
        chunks.push(chunk);
        size += chunk.length;
      };
      child.stdout.on("data", keep);
      child.stderr.on("data", keep);
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);
      const text = () =>
        stripVTControlCharacters(Buffer.concat(chunks).toString("utf8").slice(0, CAP));
      let failure: NodeJS.ErrnoException | undefined;
      child.once("error", (error: NodeJS.ErrnoException) => (failure = error));
      // A program that cannot start emits `error` and then `close`.
      child.once("close", (code) => {
        clearTimeout(timer);
        const missing = failure?.code === "ENOENT";
        resolve({
          missing,
          code: failure ? null : code,
          output: failure ? (missing ? "" : failure.message) : text(),
          timedOut,
        });
      });
      return promise;
    },
  };
}
