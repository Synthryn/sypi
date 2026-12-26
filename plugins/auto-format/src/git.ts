import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { safeGit } from "@synthryn/sypi/sdk/process";
import { formatterEnv } from "./format.ts";

/** NUL-separated output of a git command in `cwd`; empty outside a repository or on any failure. */
async function git(cwd: string, args: readonly string[]): Promise<string[]> {
  const { promise, resolve: done } = Promise.withResolvers<string[]>();
  const safe = await safeGit(cwd, args, { env: formatterEnv(cwd) }).catch(() => undefined);
  if (safe === undefined) return [];
  const child = spawn("git", safe.args, {
    cwd,
    env: safe.env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const out: Buffer[] = [];
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
  const finish = (code: number | null) => {
    clearTimeout(timer);
    done(code === 0 ? Buffer.concat(out).toString("utf8").split("\0").filter(Boolean) : []);
  };
  child.on("error", () => finish(1));
  child.on("close", finish);
  return promise;
}

/**
 * The files git reports as changed under `cwd` since the last commit (staged or not, not deleted)
 * plus untracked ones, as absolute paths.
 */
export async function changedFiles(cwd: string): Promise<string[]> {
  const [tracked, untracked] = await Promise.all([
    git(cwd, ["diff", "--name-only", "--diff-filter=d", "--relative", "-z", "HEAD"]),
    git(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return [...new Set([...tracked, ...untracked])].map((path) => resolve(cwd, path));
}
