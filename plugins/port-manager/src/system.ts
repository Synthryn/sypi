import { spawn } from "node:child_process";
import { accessSync, constants, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

/** What the plugin asks of the machine; tests replace it with recorded command output. */
export interface System {
  readonly platform: NodeJS.Platform;
  /** The program called `name` in the given folders or the usual system ones. */
  find(name: string, folders: readonly string[]): string | undefined;
  run(argv: readonly string[], timeoutMs: number): Promise<{ code: number | null; stdout: string }>;
  /** The working folder of a process where the system keeps it as a link (`/proc`), else undefined. */
  procCwd(pid: number): string | undefined;
  signal(pid: number, signal: "SIGTERM" | "SIGKILL" | 0): "sent" | "gone" | "denied";
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Starts a program detached; the error text if it could not start. */
  launch(argv: readonly string[]): Promise<string | undefined>;
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where these tools usually live. */
const SYSTEM_FOLDERS = [
  "/usr/sbin",
  "/sbin",
  "/usr/bin",
  "/bin",
  "/usr/local/bin",
  "/opt/homebrew/bin",
];

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export const realSystem: System = {
  platform: process.platform,
  find: (name, folders) =>
    [...folders, ...SYSTEM_FOLDERS].map((dir) => join(dir, name)).find(executable),
  run(argv, timeoutMs) {
    const { promise, resolve } = Promise.withResolvers<{ code: number | null; stdout: string }>();
    const [program = "", ...rest] = argv;
    const chunks: Buffer[] = [];
    const child = spawn(program, rest, {
      env: { PATH: SYSTEM_FOLDERS.join(":"), LANG: "C", LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    const finish = (code: number | null) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: stripVTControlCharacters(Buffer.concat(chunks).toString("utf8")),
      });
    };
    child.once("error", () => finish(null));
    child.once("close", finish);
    return promise;
  },
  procCwd(pid) {
    try {
      return readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      return undefined;
    }
  },
  signal(pid, signal) {
    try {
      process.kill(pid, signal);
      return "sent";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "denied";
    }
  },
  sleep(ms) {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, ms);
    return promise;
  },
  now: () => Date.now(),
  launch(argv) {
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    const [program = "", ...rest] = argv;
    const child = spawn(program, rest, {
      env: { PATH: SYSTEM_FOLDERS.join(":"), HOME: process.env["HOME"] ?? "" },
      stdio: "ignore",
      detached: true,
    });
    child.once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "ENOENT" ? `${program}: command not found` : error.message),
    );
    child.once("spawn", () => {
      child.unref();
      resolve(undefined);
    });
    return promise;
  },
};
