import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import { DbError, type Connection } from "./config.ts";

export interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  /** The output passed the byte cap and the program was stopped; `stdout` ends at the cap. */
  readonly truncated: boolean;
}
export interface RunOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly stdin?: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal: AbortSignal | undefined;
  /** What a failed start or a stop is called in a message. */
  readonly name: string;
  /** The statement may have changed data by the time the program is stopped. */
  readonly writes: boolean;
}

const USUAL = [
  "/opt/homebrew/bin",
  "/opt/homebrew/opt/libpq/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];
const INSTALL_HINT: Record<string, string> = {
  psql: "Install the PostgreSQL client (psql) or set psql in the package settings to its path.",
  mysql: "Install the MySQL client (mysql) or set mysql in the package settings to its path.",
};

/** The environment a client or helper runs in: a small fixed one, never the runtime's. */
export function baseEnv(): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [dirname(process.execPath), process.env["PATH"], ...USUAL]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

/** Runs a program with no shell until it exits, the timeout passes, the signal aborts or the output passes the cap. */
export function run(argv: readonly string[], options: RunOptions): Promise<Ran> {
  const [program = "", ...args] = argv;
  const { promise, resolve: done, reject } = Promise.withResolvers<Ran>();
  const child = spawn(program, args, {
    env: options.env,
    stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    shell: false,
  });
  let stdout = "";
  let stderr = "";
  let truncated = false;
  let stopped: string | undefined;
  const stop = (why: string) => {
    stopped ??= why;
    child.kill("SIGKILL");
  };
  const timer = setTimeout(
    () => stop(`${options.name} ran over ${options.timeoutMs / 1000} s and was stopped`),
    options.timeoutMs,
  );
  const abort = () => stop(`${options.name} was cancelled`);
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (piece: string) => {
    if (truncated) return;
    stdout += piece;
    if (stdout.length >= options.maxBytes) {
      truncated = true;
      stdout = stdout.slice(0, options.maxBytes);
      child.kill("SIGKILL");
    }
  });
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (piece: string) => {
    if (stderr.length < 8000) stderr += piece;
  });
  child.stdin?.on("error", () => undefined);
  if (options.stdin !== undefined) child.stdin?.end(options.stdin);
  child.on("error", (error: NodeJS.ErrnoException) => {
    clearTimeout(timer);
    reject(
      new DbError(
        error.code === "ENOENT"
          ? `${options.name} is not installed. ${INSTALL_HINT[options.name] ?? ""}`.trim()
          : `${options.name} could not start: ${error.message}`,
      ),
    );
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    if (stopped !== undefined)
      reject(new DbError(`${stopped}.`, options.writes ? "unknown" : "none"));
    else done({ stdout, stderr, code, truncated });
  });
  return promise;
}

/** The stored secret the host handed over, else the password in `connection.passwordFile` (not readable by anyone else); empty when none is set. */
export function password(connection: Connection, secret?: string): string {
  if (secret !== undefined) return secret;
  if (connection.passwordFile === "") return "";
  const file = resolve(connection.passwordFile.replace(/^~(?=\/)/u, homedir()));
  try {
    if (process.platform !== "win32" && (statSync(file).mode & 0o077) !== 0)
      throw new DbError(`${file} is readable by other users: run chmod 600 on it.`);
    return readFileSync(file, "utf8").replace(/\r?\n$/u, "");
  } catch (error) {
    if (error instanceof DbError) throw error;
    throw new DbError(`The password file ${file} cannot be read: ${(error as Error).message}`);
  }
}
