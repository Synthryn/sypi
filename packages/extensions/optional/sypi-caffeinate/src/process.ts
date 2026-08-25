import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { tmpdir } from "node:os";
import process from "node:process";
import type { InhibitorCommand, ProcessHandle } from "./types.ts";

export interface ProcessFactory {
  readonly spawn: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ProcessHandle;
}

export const liveProcessFactory: ProcessFactory = {
  spawn: (command, args, options): ChildProcess => spawn(command, [...args], options),
};

export interface ProcessRuntime {
  readonly platform?: NodeJS.Platform;
  readonly environment?: NodeJS.ProcessEnv;
}

const POSIX_ENVIRONMENT_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
] as const;
const WINDOWS_ENVIRONMENT_KEYS = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
] as const;

function environmentValue(
  environment: NodeJS.ProcessEnv,
  key: string,
  caseInsensitive: boolean,
): string | undefined {
  if (!caseInsensitive) return environment[key];
  const found = Object.entries(environment).find(([candidate]) => candidate.toUpperCase() === key);
  return found?.[1];
}

export function inhibitorEnvironment(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const keys = platform === "win32" ? WINDOWS_ENVIRONMENT_KEYS : POSIX_ENVIRONMENT_KEYS;
  const safe: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = environmentValue(environment, key, platform === "win32");
    if (value !== undefined) safe[key] = value;
  }
  return safe;
}

export function startInhibitor(
  command: InhibitorCommand,
  factory: ProcessFactory,
  onError: (error: Error) => void,
  onExit: (code: number | null, signal: NodeJS.Signals | null) => void,
  runtime: ProcessRuntime = {},
): ProcessHandle {
  const platform = runtime.platform ?? process.platform;
  const child = factory.spawn(command.command, command.args, {
    cwd: tmpdir(),
    detached: false,
    env: inhibitorEnvironment(platform, runtime.environment ?? process.env),
    shell: false,
    stdio: [command.releaseOnStdinClose ? "pipe" : "ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  child.once("error", onError);
  child.once("exit", onExit);
  return child;
}

export function stopInhibitor(child: ProcessHandle, command: InhibitorCommand | undefined): void {
  child.removeAllListeners("error");
  child.removeAllListeners("exit");
  if (child.killed) return;
  if (command?.releaseOnStdinClose && child.stdin !== null && !child.stdin.destroyed) {
    child.stdin.end();
    return;
  }
  child.kill(process.platform === "win32" ? undefined : "SIGTERM");
}
