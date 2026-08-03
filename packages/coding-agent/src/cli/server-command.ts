import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

const SERVER_EXECUTABLE = "sypi-server";

type ServerCommandName = "start" | "attach" | "status" | "stop";

const SERVER_COMMAND_ALIASES: Readonly<Record<ServerCommandName, string>> = {
  start: "spawn",
  attach: "rpc-stream",
  status: "status",
  stop: "stop",
};

interface ServerCommandProcess {
  once(event: "error", listener: (error: Error) => void): ChildProcess;
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): ChildProcess;
}

export type SpawnServerCommand = (
  executable: string,
  args: readonly string[],
  options: { stdio: "inherit" },
) => ServerCommandProcess;

function isServerCommandName(value: string | undefined): value is ServerCommandName {
  return value !== undefined && Object.hasOwn(SERVER_COMMAND_ALIASES, value);
}

export function resolveServerCommandArgs(args: readonly string[]): readonly string[] | undefined {
  const command = args[0];
  if (!isServerCommandName(command)) return undefined;
  return [SERVER_COMMAND_ALIASES[command], ...args.slice(1)];
}

function missingServerMessage(): string {
  return "server commands require the optional @synthryn/sypi-server package; install it, then retry";
}

export async function runServerCommand(
  args: readonly string[],
  spawnCommand: SpawnServerCommand = (executable, childArgs, options) =>
    spawn(executable, childArgs, options),
): Promise<number | undefined> {
  const childArgs = resolveServerCommandArgs(args);
  if (childArgs === undefined) return undefined;

  return new Promise<number>((resolve, reject) => {
    const child = spawnCommand(SERVER_EXECUTABLE, childArgs, { stdio: "inherit" });
    child.once("error", (error) => {
      const cause = error as NodeJS.ErrnoException;
      reject(cause.code === "ENOENT" ? new Error(missingServerMessage(), { cause: error }) : error);
    });
    child.once("exit", (code, signal) => {
      if (code !== null) {
        resolve(code);
        return;
      }
      reject(new Error(`server command stopped by ${signal ?? "unknown signal"}`));
    });
  });
}
