import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ANCHOR_MARKER = "sypi.anchor.bootstrap";

/** Where live owned sessions are listed so a later runtime can find the ones its predecessor left. */
export const sessionRegistryDirectory = (stateDirectory: string): string =>
  join(stateDirectory, "plugin-hosts");

/** Lists one session (its anchor's pid is its process group) under the runtime that owns it. */
export function registerSession(directory: string, pid: number): () => void {
  const file = join(directory, String(pid));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(file, String(process.pid), { mode: 0o600 });
  return () => rmSync(file, { force: true });
}

const alive = (pid: number, group = false): boolean => {
  try {
    process.kill(group ? -pid : pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The command line of `pid`, or `undefined` when no such process exists. */
async function commandOf(pid: number): Promise<string | undefined> {
  try {
    return (await run("ps", ["-o", "command=", "-p", String(pid)])).stdout;
  } catch {
    return undefined;
  }
}

/**
 * Kills the process groups of sessions whose runtime is gone and drops their entries. A session
 * whose runtime still lives is left alone; a leader that is not an anchor (its pid was reused) is
 * never signalled. Returns how many groups were killed.
 */
export async function reapStaleSessions(directory: string): Promise<number> {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return 0;
  }
  let reaped = 0;
  for (const name of names) {
    const pid = Number(name);
    const file = join(directory, name);
    if (!Number.isSafeInteger(pid) || pid <= 1) continue;
    const owner = Number(readFileSync(file, "utf8"));
    if (owner === process.pid || (Number.isSafeInteger(owner) && alive(owner))) continue;
    if (alive(pid, true)) {
      const command = await commandOf(pid);
      // A live leader must be the anchor; a group whose leader died is only its orphans.
      if (command === undefined || command.includes(ANCHOR_MARKER)) {
        try {
          process.kill(-pid, "SIGKILL");
          reaped++;
        } catch {
          // The group emptied between the check and the signal.
        }
      }
    }
    rmSync(file, { force: true });
  }
  return reaped;
}
