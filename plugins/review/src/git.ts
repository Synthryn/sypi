import { spawn } from "node:child_process";
import { safeGit } from "@synthryn/sypi/sdk/process";

export class GitError extends Error {}

/** Inherited GIT_* variables would redirect or hijack the command. */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", LC_ALL: "C.UTF-8" };
}

export interface Ran {
  readonly code: number;
  readonly stdout: string;
}

const MAX_OUT = 4_000_000;

/** One read-only git subcommand with an argv array (never a shell) in `cwd`. */
export async function run(cwd: string, args: readonly string[], timeoutMs = 15_000): Promise<Ran> {
  const safe = await safeGit(cwd, ["-c", "core.quotepath=false", ...args], {
    env: environment(),
  }).catch((error: Error) => {
    throw new GitError(`Cannot run git: ${error.message}`);
  });
  return new Promise((resolve, reject) => {
    const child = spawn("git", safe.args, {
      cwd,
      env: safe.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUT) child.kill("SIGKILL");
      else out.push(chunk);
    });
    child.stderr.resume();
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new GitError(`Cannot run git: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) return reject(new GitError("git timed out or printed too much"));
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8") });
    });
  });
}

/** Revisions: no option-looking text, no whitespace, no shell or glob characters. */
const REV = /^[A-Za-z0-9_][A-Za-z0-9._/~^@{}+-]{0,199}$/u;
export const isRevision = (value: string) => REV.test(value) && !value.includes("..");
