import { spawn } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

/** One isolated child's checkout: its own worktree and branch, branched from the parent's HEAD. */
export interface ChildWorktree {
  /** The directory the child's file tools are rooted at (inside the worktree, matching the workspace's own position in the repository). */
  readonly root: string;
  readonly path: string;
  readonly branch: string;
  /** The repository's top level, where a patch applies. */
  readonly repository: string;
}

export interface ChildWorktreeDiff {
  readonly files: readonly string[];
  readonly stat: string;
  readonly patch: string;
}

export class WorktreeError extends Error {}

const MAX_OUTPUT = 32 * 1024 * 1024;

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

// Inherited GIT_* variables would redirect the command; repository hooks never run for host-owned operations.
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env))
    if (!name.startsWith("GIT_")) env[name] = value;
  env["GIT_TERMINAL_PROMPT"] = "0";
  env["GIT_OPTIONAL_LOCKS"] = "0";
  return env;
}

function git(cwd: string, args: readonly string[], input?: string): Promise<Ran> {
  // Executor form: this package's lib target predates Promise.withResolvers.
  return new Promise((resolve, reject) => {
    const child = spawn(
      "git",
      ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
      { cwd, env: environment(), stdio: ["pipe", "pipe", "pipe"] },
    );
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) child.kill();
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (size > MAX_OUTPUT)
        reject(new WorktreeError("the child's changes are too large to apply"));
      else
        resolve({
          code: code ?? 1,
          out: Buffer.concat(out).toString("utf8"),
          err: Buffer.concat(err).toString("utf8"),
        });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function checked(cwd: string, args: readonly string[], input?: string): Promise<string> {
  const ran = await git(cwd, args, input);
  if (ran.code !== 0)
    throw new WorktreeError(ran.err.trim().slice(0, 1024) || `git ${args[0]} failed`);
  return ran.out;
}

/**
 * Host-owned git worktrees for isolated children, kept under one SyPi-managed directory: created
 * at child start, merged into the workspace on Apply, removed on Apply or Discard.
 */
export class ChildWorktrees {
  private readonly workspace: string;
  private readonly directory: string;
  constructor(workspace: string, directory: string) {
    this.workspace = workspace;
    this.directory = directory;
  }
  async create(id: string): Promise<ChildWorktree> {
    const top = (await checked(this.workspace, ["rev-parse", "--show-toplevel"])).trim();
    const prefix = (await checked(this.workspace, ["rev-parse", "--show-prefix"])).trim();
    await checked(top, ["rev-parse", "--verify", "HEAD"]);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(await realpath(this.directory), id);
    const branch = `sypi/child-${id.slice(0, 8)}`;
    await checked(top, ["worktree", "add", "--quiet", "-b", branch, path, "HEAD"]);
    return { root: join(path, prefix).replace(/\/$/u, ""), path, branch, repository: top };
  }
  /** Everything the child changed, as one reviewable patch; nothing is committed anywhere. */
  async diff(worktree: ChildWorktree): Promise<ChildWorktreeDiff> {
    await checked(worktree.path, ["add", "-A"]);
    const flags = ["--cached", "--no-ext-diff", "--no-textconv", "--no-color"];
    const [names, stat, patch] = await Promise.all([
      checked(worktree.path, ["diff", ...flags, "--name-only", "HEAD"]),
      checked(worktree.path, ["diff", ...flags, "--stat", "HEAD"]),
      checked(worktree.path, ["diff", ...flags, "--binary", "HEAD"]),
    ]);
    return { files: names.split("\n").filter(Boolean), stat: stat.trim(), patch };
  }
  /** Applies the child's changes to the workspace's files, leaving them uncommitted; refuses on a conflict. */
  async apply(worktree: ChildWorktree): Promise<ChildWorktreeDiff> {
    const diff = await this.diff(worktree);
    if (diff.patch.length === 0) return diff;
    const flags = ["apply", "--whitespace=nowarn"];
    await checked(worktree.repository, [...flags, "--check"], diff.patch).catch(
      (error: unknown) => {
        throw new WorktreeError(
          `the child's changes do not apply to the current files (${String(error instanceof Error ? error.message : error).slice(0, 400)}); the worktree is kept`,
        );
      },
    );
    await checked(worktree.repository, flags, diff.patch);
    return diff;
  }
  async remove(worktree: ChildWorktree): Promise<void> {
    await git(worktree.repository, ["worktree", "remove", "--force", worktree.path]);
    await git(worktree.repository, ["branch", "-D", worktree.branch]);
    await git(worktree.repository, ["worktree", "prune"]);
  }
}
