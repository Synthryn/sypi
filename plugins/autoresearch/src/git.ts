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

  /** What `create` recorded for each worktree: its real top folder and git dir. Nothing else is trusted later. */
  private readonly made = new Map<string, { top: string; gitDir: string }>();

  /** The flags every worktree command runs with: fixed locations, no hooks, no fsmonitor. */
  private scoped(cwd: string, args: readonly string[]): string[] {
    const rec = this.made.get(realpathSync(cwd));
    if (!rec) throw new Error("Refused: this folder was not created as an autoresearch worktree.");
    return [
      `--git-dir=${rec.gitDir}`,
      `--work-tree=${rec.top}`,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      ...args,
    ];
  }

  /** Throws unless `cwd` is the linked worktree `create` made, still pointing at its own git dir, on an `autoresearch/*` branch. */
  async assertWorktree(cwd: string): Promise<void> {
    const dir = await git(cwd, [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "rev-parse",
      "--path-format=absolute",
      "--git-dir",
      "--git-common-dir",
      "--show-toplevel",
      "--absolute-git-dir",
    ]);
    const [gitDir, common, top, absolute] = dir.split("\n");
    if (
      gitDir === undefined ||
      common === undefined ||
      realpathSync(gitDir) === realpathSync(common)
    )
      throw new Error("Refused: this is a main checkout, not an autoresearch worktree.");
    const branch = await git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "");
    if (!branch.startsWith(PREFIX))
      throw new Error(`Refused: branch “${branch}” is not an ${PREFIX}* branch.`);
    const rec = this.made.get(realpathSync(cwd));
    if (
      !rec ||
      top === undefined ||
      absolute === undefined ||
      realpathSync(top) !== rec.top ||
      realpathSync(absolute) !== rec.gitDir
    )
      throw new Error(
        "Refused: this worktree no longer points at the git dir it was created with.",
      );
  }

  private async inWorktree(cwd: string, args: readonly string[]): Promise<string> {
    await this.assertWorktree(cwd);
    return git(cwd, this.scoped(cwd, args));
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
    const [top = "", gitDir = ""] = (
      await git(path, ["rev-parse", "--show-toplevel", "--absolute-git-dir"])
    ).split("\n");
    this.made.set(realpathSync(path), { top: realpathSync(top), gitDir: realpathSync(gitDir) });
    return { branch, base };
  }

  async head(cwd: string): Promise<string> {
    return git(cwd, this.scoped(cwd, ["rev-parse", "HEAD"]));
  }

  /** Tracked files of the worktree. */
  async files(cwd: string): Promise<string[]> {
    return (await git(cwd, this.scoped(cwd, ["ls-files"]))).split("\n").filter(Boolean);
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
