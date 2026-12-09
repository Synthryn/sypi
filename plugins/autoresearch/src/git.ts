import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "./bench.ts";

const run = promisify(execFile);
export const PREFIX = "autoresearch/";
/** Branch names: what `git check-ref-format` accepts without surprises, kept short. */
const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/u;

export const nameError = (name: string): string | undefined =>
  NAME.test(name) ? undefined : "An experiment name is 1-40 characters: a-z, 0-9, - and _.";

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run("git", [...args], {
    cwd,
    env: { ...childEnv(), GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

/**
 * Git for experiments. Every command that changes a checkout goes through `inWorktree`, which refuses
 * anything but a linked worktree on an `autoresearch/*` branch, so the person's own checkout and
 * branch cannot be reached by mistake or by a wrong path.
 */
export class Worktrees {
  /** `repo` is the person's checkout; only read from, and `worktree add`ed against. */
  constructor(readonly repo: string) {}

  /** Throws unless `cwd` is a linked worktree whose branch starts with `autoresearch/`. */
  async assertWorktree(cwd: string): Promise<void> {
    const dir = await git(cwd, [
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
    ]);
    const [gitDir, common] = dir.split("\n");
    if (
      gitDir === undefined ||
      common === undefined ||
      realpathSync(gitDir) === realpathSync(common)
    )
      throw new Error("Refused: this is a main checkout, not an autoresearch worktree.");
    const branch = await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "");
    if (!branch.startsWith(PREFIX))
      throw new Error(`Refused: branch “${branch}” is not an ${PREFIX}* branch.`);
  }

  private async inWorktree(cwd: string, args: readonly string[]): Promise<string> {
    await this.assertWorktree(cwd);
    return git(cwd, args);
  }

  /** A new worktree on a new branch `autoresearch/<name>` from the checkout's HEAD; never touches the checkout's files or branch. */
  async create(name: string, path: string): Promise<{ branch: string; base: string }> {
    const bad = nameError(name);
    if (bad) throw new Error(bad);
    const branch = `${PREFIX}${name}`;
    if ((await git(this.repo, ["branch", "--list", branch])) !== "")
      throw new Error(`The branch ${branch} already exists: pick another name.`);
    const base = await git(this.repo, ["rev-parse", "HEAD"]);
    await git(this.repo, ["worktree", "add", "-q", "-b", branch, resolve(path), base]);
    return { branch, base };
  }

  head(cwd: string): Promise<string> {
    return git(cwd, ["rev-parse", "HEAD"]);
  }

  /** Tracked files of the worktree. */
  async files(cwd: string): Promise<string[]> {
    return (await git(cwd, ["ls-files"])).split("\n").filter(Boolean);
  }

  async dirty(cwd: string): Promise<boolean> {
    return (await this.inWorktree(cwd, ["status", "--porcelain"])) !== "";
  }

  /** Commits everything in the worktree and returns the new commit. */
  async commit(cwd: string, message: string): Promise<string> {
    await this.inWorktree(cwd, ["add", "-A"]);
    await this.inWorktree(cwd, [
      "-c",
      "user.name=autoresearch",
      "-c",
      "user.email=autoresearch@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--no-verify",
      "-m",
      message,
    ]);
    return this.head(cwd);
  }

  /** Puts the worktree back to its last commit, new files included (they are staged first so the reset removes them). */
  async discard(cwd: string): Promise<void> {
    await this.inWorktree(cwd, ["add", "-A"]);
    await this.inWorktree(cwd, ["reset", "-q", "--hard", "HEAD"]);
  }
}
