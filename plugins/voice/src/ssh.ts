import { execFileSync } from "node:child_process";
import { basename } from "node:path";

const VARIABLES = ["SSH_CONNECTION", "SSH_TTY", "SSH_CLIENT"] as const;

/** `[parent pid, program name]` of a process, or undefined when it cannot be read. */
type Lookup = (pid: number) => readonly [number, string] | undefined;

const psLookup: Lookup = (pid) => {
  try {
    const out = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 1000,
      env: { PATH: "/bin:/usr/bin" },
    }).trim();
    const match = /^(\d+)\s+(.+)$/u.exec(out);
    return match?.[1] && match[2] ? [Number(match[1]), basename(match[2])] : undefined;
  } catch {
    return undefined;
  }
};

let cached: boolean | undefined;

/**
 * Whether this process was started from an SSH login: the SSH variables when the runtime handed them
 * down, otherwise an `sshd` among its ancestors. The microphone used is then the remote machine's.
 */
export function overSsh(
  env: Readonly<Record<string, string | undefined>> = process.env,
  lookup: Lookup = psLookup,
  start: number = process.pid,
): boolean {
  if (VARIABLES.some((name) => env[name])) return true;
  if (lookup === psLookup && cached !== undefined) return cached;
  let found = false;
  for (let pid = start, hops = 0; pid > 1 && hops < 16; hops++) {
    const entry = lookup(pid);
    if (!entry) break;
    if (entry[1].startsWith("sshd")) {
      found = true;
      break;
    }
    pid = entry[0];
  }
  if (lookup === psLookup) cached = found;
  return found;
}
