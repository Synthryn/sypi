import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { runsWindows } from "./command-platform.ts";

const run = promisify(execFile);
const ANCHOR_MARKER = "sypi.anchor.bootstrap";

/** Where live owned sessions are listed so a later runtime can find the ones its predecessor left. */
export const sessionRegistryDirectory = (stateDirectory: string): string =>
  join(stateDirectory, "plugin-hosts");

/** When `pid` started, as `ps` prints it; empty when it is gone. Identifies a process across pid reuse. */
function startOf(pid: number): string {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Lists one process group (its leader's pid is the group) under the runtime that owns it. A group
 * whose leader is not an anchor records when that leader started, so a reused pid is never signalled.
 */
export function registerSession(directory: string, pid: number, identify = false): () => void {
  // A Windows job ends a dead runtime's processes, so there is nothing to reap. `ps` is not a
  // Windows program, and looking it up would search the current folder first.
  if (runsWindows()) return () => {};
  const file = join(directory, String(pid));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(file, `${process.pid}\n${identify ? startOf(pid) : ""}`, { mode: 0o600 });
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
  if (runsWindows()) return 0;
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
    const [ownerText = "", started = ""] = readFileSync(file, "utf8").split("\n");
    const owner = Number(ownerText);
    if (owner === process.pid || (Number.isSafeInteger(owner) && alive(owner))) continue;
    if (alive(pid, true)) {
      const command = await commandOf(pid);
      // A live leader must be the anchor or the process registered; a group whose leader died is only its orphans.
      if (
        command === undefined ||
        (started === "" ? command.includes(ANCHOR_MARKER) : startOf(pid) === started)
      ) {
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
