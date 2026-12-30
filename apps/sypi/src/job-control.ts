import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export interface ProcessEntry {
  readonly parent: string;
  readonly group: string;
  /** The session on Linux; elsewhere the controlling terminal, which one session owns. */
  readonly session: string;
}

export type ProcessTable = (pid: string) => ProcessEntry | undefined;

/**
 * Whether something is there to continue this process after it stops: an ancestor in another process
 * group of the same session, which is what a job-control shell is. A process started as a terminal's
 * own command has none, and stopping it freezes that terminal for good. Unknown counts as yes.
 */
export function hasJobControlShell(
  processes: ProcessTable = processTable(),
  pid: string = String(process.pid),
): boolean {
  const own = processes(pid);
  if (own === undefined) return true;
  let ancestor = processes(own.parent);
  // Wrappers such as `npm run` share the group and stop with it.
  while (ancestor !== undefined && ancestor.group === own.group) {
    ancestor = processes(ancestor.parent);
  }
  return ancestor?.session === own.session;
}

function processTable(): ProcessTable {
  return process.platform === "linux" ? procEntry : psTable();
}

function procEntry(pid: string): ProcessEntry | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name before the last ")" may itself hold spaces and parentheses.
    const [, parent, group, session] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (parent === undefined || group === undefined || session === undefined) return undefined;
    return { parent, group, session };
  } catch {
    return undefined;
  }
}

function psTable(): ProcessTable {
  const listed = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,tty="], {
    encoding: "utf8",
    timeout: 2_000,
  });
  const entries = new Map<string, ProcessEntry>();
  for (const line of listed.status === 0 ? listed.stdout.split("\n") : []) {
    const [pid, parent, group, session] = line.trim().split(/\s+/u);
    if (pid === undefined || parent === undefined || group === undefined) continue;
    if (session !== undefined) entries.set(pid, { parent, group, session });
  }
  return (pid) => entries.get(pid);
}
