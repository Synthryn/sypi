import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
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

export function startInhibitor(
  command: InhibitorCommand,
  factory: ProcessFactory,
  onError: (error: Error) => void,
  onExit: (code: number | null, signal: NodeJS.Signals | null) => void,
): ProcessHandle {
  const child = factory.spawn(command.command, command.args, {
    detached: false,
    shell: false,
    stdio: [command.releaseOnStdinClose ? "pipe" : "ignore", "ignore", "ignore"],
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
