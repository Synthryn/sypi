import { spawn } from "node:child_process";
import { safeGit } from "@synthryn/sypi/sdk/process";

export interface Change {
  /** `A` added, `M` modified, `D` deleted, `R` renamed, `C` copied, `T` type changed. */
  readonly status: string;
  readonly path: string;
  /** The old path of a rename. */
  readonly from?: string;
  /** Lines added and removed; null for binary files. */
  readonly added: number | null;
  readonly removed: number | null;
}

/** NUL-separated output of a read-only git command in `cwd`; undefined outside a repository or on any failure. */
async function git(cwd: string, args: readonly string[]): Promise<string[] | undefined> {
  const { promise, resolve } = Promise.withResolvers<string[] | undefined>();
  const safe = await safeGit(cwd, ["-c", "core.quotepath=false", ...args]).catch(() => undefined);
  if (safe === undefined) return undefined;
  const child = spawn("git", safe.args, {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
    env: safe.env,
  });
  const out: Buffer[] = [];
  const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  const finish = (code: number | null) => {
    clearTimeout(timer);
    resolve(code === 0 ? Buffer.concat(out).toString("utf8").split("\0") : undefined);
  };
  child.on("error", () => finish(1));
  child.on("close", finish);
  return promise;
}

/** Parses `--name-status -z`: `A\0path\0`, and `R100\0old\0new\0` for renames and copies. */
export function parseStatus(
  tokens: readonly string[],
): { status: string; path: string; from?: string }[] {
  const out: { status: string; path: string; from?: string }[] = [];
  for (let at = 0; at < tokens.length;) {
    const code = tokens[at++] ?? "";
    if (code === "") continue;
    const status = code[0] as string;
    if (status === "R" || status === "C") {
      const from = tokens[at++] ?? "";
      out.push({ status, path: tokens[at++] ?? "", from });
    } else out.push({ status, path: tokens[at++] ?? "" });
  }
  return out;
}

/** Parses `--numstat -z`: `add\tdel\tpath\0`, and `add\tdel\t\0old\0new\0` for renames. */
export function parseNumstat(
  tokens: readonly string[],
): Map<string, [number | null, number | null]> {
  const out = new Map<string, [number | null, number | null]>();
  for (let at = 0; at < tokens.length;) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/u.exec(tokens[at++] ?? "");
    if (!m) continue;
    let path = m[3] as string;
    if (path === "") {
      at++;
      path = tokens[at++] ?? "";
    }
    out.set(path, [m[1] === "-" ? null : Number(m[1]), m[2] === "-" ? null : Number(m[2])]);
  }
  return out;
}

/** What is staged in the repository at `cwd`, or undefined when it is not a git repository. */
export async function stagedChanges(cwd: string): Promise<Change[] | undefined> {
  const [status, numstat] = await Promise.all([
    git(cwd, ["diff", "--cached", "--name-status", "-z", "-M"]),
    git(cwd, ["diff", "--cached", "--numstat", "-z", "-M"]),
  ]);
  if (status === undefined || numstat === undefined) return undefined;
  const counts = parseNumstat(numstat);
  return parseStatus(status).map((change) => {
    const [added = null, removed = null] = counts.get(change.path) ?? [];
    return { ...change, added, removed };
  });
}
