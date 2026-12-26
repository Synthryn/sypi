// The read-only git runner, as the git plugin has it: plugins ship standalone, so git-graph keeps its own copy.
import { spawn } from "node:child_process";
import { safeGit } from "@synthryn/sypi/sdk/process";

/** A refusal or git failure; `effects` says whether the repository may already have changed. */
export class GitError extends Error {
  readonly effects: "none" | "known" | "unknown";
  constructor(message: string, effects: "none" | "known" | "unknown" = "none") {
    super(message);
    this.effects = effects;
  }
}

export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Output hit the byte cap and git was stopped. */
  readonly truncated: boolean;
  /** Filter drivers that were not run. */
  readonly skipped: readonly string[];
}
export interface RunOptions {
  readonly input?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Let the repository's hooks run; only for the commit the user approved. */
  readonly trusted?: boolean;
}

/** Inherited GIT_* variables (GIT_DIR, GIT_EXTERNAL_DIFF, ...) would redirect or hijack the command. */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    GIT_EDITOR: "true",
    LC_ALL: "C.UTF-8",
  };
}

/** Runs one git subcommand with an argv array (never a shell) in the workspace. */
export async function run(
  cwd: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<Ran> {
  const { input, timeoutMs = 15_000, maxBytes = 32_000, trusted = false } = options;
  const safe = await safeGit(cwd, ["-c", "core.quotepath=false", ...args], {
    env: environment(),
    hooks: trusted,
  }).catch((error: Error) => {
    throw new GitError(`Cannot run git: ${error.message}`);
  });
  return new Promise((resolve, reject) => {
    const child = spawn("git", safe.args, {
      cwd,
      env: safe.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const room = maxBytes - size;
      out.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(chunk.length, room);
      if (chunk.length >= room) {
        truncated = true;
        child.kill("SIGKILL");
      }
    });
    let errSize = 0;
    child.stderr.on("data", (chunk: Buffer) => {
      if (errSize < 16_000) err.push(chunk);
      errSize += chunk.length;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new GitError(`Cannot run git: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal && !truncated) return reject(new GitError("git timed out", "unknown"));
      resolve({
        code: truncated ? 0 : (code ?? 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        truncated,
        skipped: safe.skipped,
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/** Like `run`, but a failing exit becomes a GitError carrying git's own message. */
export async function git(
  cwd: string,
  args: readonly string[],
  options?: RunOptions,
): Promise<Ran> {
  const ran = await run(cwd, args, options);
  if (ran.code !== 0) {
    const said = (ran.stderr || ran.stdout).trim();
    throw new GitError(
      /not a git repository/u.test(said)
        ? "This folder is not inside a git repository."
        : said.slice(0, 2000) || `git ${args[0]} failed`,
    );
  }
  return ran;
}

// Revisions and ranges: no option-looking text, no whitespace, no shell or glob characters.
const REV = /^[A-Za-z0-9_][A-Za-z0-9._/~^@{}+-]{0,199}$/u;
export function revision(value: unknown, label = "revision"): string {
  if (typeof value !== "string" || !REV.test(value))
    throw new GitError(`Invalid ${label}: use a branch, tag, commit or a..b range`);
  return value;
}
/** A workspace-relative path: no absolute path, no `..` segment, no NUL. */
export function relativePath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value === "" ||
    Buffer.byteLength(value) > 512 ||
    value.includes("\0") ||
    value.startsWith("/") ||
    value.split(/[\\/]/u).includes("..")
  )
    throw new GitError("Invalid path: use a workspace-relative path without '..'");
  return value;
}
