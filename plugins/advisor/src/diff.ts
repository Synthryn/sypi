import { spawn } from "node:child_process";
import { safeGit } from "@synthryn/sypi/sdk/process";

async function git(cwd: string, args: readonly string[], bytes: number): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  const safe = await safeGit(cwd, ["-c", "core.quotepath=false", "diff", "--no-color", ...args], {
    env: { ...env, LC_ALL: "C.UTF-8" },
  }).catch(() => undefined);
  if (safe === undefined) return "";
  const child = spawn("git", safe.args, {
    cwd,
    env: safe.env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const out: Buffer[] = [];
  let size = 0;
  const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
  child.stdout.on("data", (chunk: Buffer) => {
    out.push(chunk.subarray(0, Math.max(0, bytes - size)));
    size += chunk.length;
    if (size >= bytes) child.kill("SIGKILL");
  });
  const done = () => {
    clearTimeout(timer);
    resolve(Buffer.concat(out).toString("utf8"));
  };
  child.on("error", done);
  child.on("close", done);
  return promise;
}

/** Staged and unstaged changes, stat first, at most `bytes`; empty outside a repository or when clean. */
export async function workingTreeDiff(cwd: string | undefined, bytes: number): Promise<string> {
  if (!cwd || bytes <= 0) return "";
  const [stat, patch] = await Promise.all([
    git(cwd, ["HEAD", "--stat=100"], 2_000),
    git(cwd, ["HEAD", "-U2"], bytes),
  ]);
  return stat.trim() === "" ? "" : `${stat.trim()}\n\n${patch}`;
}
