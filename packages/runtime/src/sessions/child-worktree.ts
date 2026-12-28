import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile, lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { changedPaths, CowError, ovnfs } from "./child-cow.ts";
import { safeGit } from "../commands/safe-git.ts";

/** One isolated child's checkout: its own worktree and branch, branched from the parent's HEAD. */
export interface ChildWorktree {
  /** The directory the child's file tools are rooted at (inside the worktree, matching the workspace's own position in the repository). */
  readonly root: string;
  readonly path: string;
  readonly branch: string;
  /** The repository's top level, where a patch applies. */
  readonly repository: string;
  /** Set for a copy-on-write checkout: its name in `ovnfs`; `branch` then names it too and `repository` is the workspace. */
  readonly cow?: string;
  /** Why Apply is refused: the checkout the child worked for cannot be told or is gone. */
  readonly blocked?: string;
  /** The commit a git worktree started from; the child's own commits are changes since it. */
  readonly base?: string;
}

interface ChildWorktreeDiff {
  readonly files: readonly string[];
  readonly stat: string;
  readonly patch: string;
}

/** A worktree a crashed runtime left holding changes nobody settled; the client offers Apply or Discard. */
export interface ChildWorktreeLeftover {
  readonly id: string;
  readonly path: string;
  readonly branch: string;
  /** The checkout the child worked for, where Apply writes. */
  readonly repository: string;
  readonly blocked?: string;
  /** The commit the child branched from; changes are everything since. */
  readonly base: string;
  readonly files: readonly string[];
  readonly stat: string;
}

export class WorktreeError extends Error {}

const MAX_OUTPUT = 32 * 1024 * 1024;

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

// Inherited GIT_* variables would redirect the command.
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env))
    if (!name.startsWith("GIT_")) env[name] = value;
  return env;
}

async function git(cwd: string, args: readonly string[], input?: string): Promise<Ran> {
  const safe = await safeGit(cwd, args, { env: environment() }).catch((error: Error) => error);
  // A repository whose settings cannot be read fails like any other git command.
  if (safe instanceof Error) return { code: 1, out: "", err: safe.message };
  // Executor form: this package's lib target predates Promise.withResolvers.
  return new Promise((done, reject) => {
    const child = spawn("git", safe.args, { cwd, env: safe.env, stdio: ["pipe", "pipe", "pipe"] });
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
        done({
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

/** The file in a worktree's git directory (never its files) naming the process that created it. */
const OWNER = "sypi-owner";

/**
 * The file beside a worktree naming the checkout it was made for. Outside the child's writable
 * folders (the sandbox also keeps it read-only), unlike the worktree's git directory.
 */
const checkoutRecord = (path: string) => `${path}.checkout`;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Host-owned git worktrees for isolated children, kept under one SyPi-managed directory: created
 * at child start, merged into the workspace on Apply, removed on Apply or Discard.
 */
export class ChildWorktrees {
  private readonly workspace: string;
  /** Where worktrees are created; the user's setting may move it while the runtime runs. */
  directory: string;
  /** The branch name each child's worktree gets, followed by the start of its id. */
  branchPrefix = "sypi/child-";
  /** Whether a worktree nobody applied outlives its run: the sweep then leaves unchanged ones in place. */
  keepAll = false;
  /** How a child's copy is made; a copy-on-write copy needs `ovnfs` and works in any folder, git or not. */
  backend: "git-worktree" | "copy-on-write" = "git-worktree";
  /** The user's `ovnfs` executable; empty looks it up on the PATH. */
  ovnfsProgram = "";
  /** Worktrees this runtime created: a marker naming this process but not listed here is a predecessor's. */
  private readonly live = new Set<string>();
  constructor(workspace: string, directory: string) {
    this.workspace = workspace;
    this.directory = directory;
  }
  /** `workspace`: the folder the child's parent works in. */
  async create(id: string, workspace = this.workspace): Promise<ChildWorktree> {
    if (this.backend === "copy-on-write") {
      const name = `sypi-${id.slice(0, 12)}`;
      const path = (
        await ovnfs(["new", "--name", name, workspace], workspace, this.ovnfsProgram)
      ).trim();
      this.live.add(path);
      return { root: path, path, branch: name, repository: workspace, cow: name };
    }
    // Git for Windows writes `/`: the checkout is named in this platform's spelling.
    const top = resolve((await checked(workspace, ["rev-parse", "--show-toplevel"])).trim());
    const prefix = (await checked(workspace, ["rev-parse", "--show-prefix"])).trim();
    const base = (await checked(top, ["rev-parse", "--verify", "HEAD"])).trim();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const path = join(await realpath(this.directory), id);
    const branch = `${this.branchPrefix}${id.slice(0, 8)}`;
    this.live.add(path);
    await checked(top, ["worktree", "add", "--quiet", "-b", branch, path, base]);
    await writeFile(checkoutRecord(path), `${top}\n`);
    const gitDirectory = (await checked(path, ["rev-parse", "--absolute-git-dir"])).trim();
    await writeFile(join(gitDirectory, OWNER), `${process.pid}\n`);
    return { root: resolve(path, prefix), path, branch, repository: top, base };
  }
  /**
   * Refuses a worktree whose git directory no longer leads back to its own repository: `commondir`
   * and `gitdir` are read-only for a sandboxed child, but a child that ran unsandboxed could
   * repoint them at another repository, whose files `git add` would then take as the child's.
   */
  private async sharesRepository(
    worktree: Pick<ChildWorktree, "path" | "repository">,
  ): Promise<void> {
    const common = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    // One at a time: a refusal must not leave the other git running inside a checkout.
    const ours = await checked(worktree.repository, common);
    const theirs = await checked(worktree.path, common);
    if ((await realpath(ours.trim())) !== (await realpath(theirs.trim())))
      throw new WorktreeError("the child's worktree no longer belongs to this repository");
  }
  /** Everything the child changed, as one reviewable patch; nothing is committed anywhere. */
  async diff(worktree: ChildWorktree, base = worktree.base ?? "HEAD"): Promise<ChildWorktreeDiff> {
    if (worktree.cow !== undefined) {
      const cwd = worktree.repository;
      const [names, stat, patch] = await Promise.all([
        ovnfs(["diff", worktree.cow], cwd, this.ovnfsProgram),
        ovnfs(["diff", worktree.cow, "--stat"], cwd, this.ovnfsProgram),
        ovnfs(["diff", worktree.cow, "-p"], cwd, this.ovnfsProgram),
      ]);
      return { files: changedPaths(names), stat: stat.trim(), patch };
    }
    await this.sharesRepository(worktree);
    await checked(worktree.path, ["add", "-A"]);
    const flags = ["--cached", "--no-ext-diff", "--no-textconv", "--no-color"];
    const [names, stat, patch] = await Promise.all([
      checked(worktree.path, ["diff", ...flags, "--name-only", "-z", base]),
      checked(worktree.path, ["diff", ...flags, "--stat", base]),
      checked(worktree.path, ["diff", ...flags, "--binary", base]),
    ]);
    return { files: names.split("\0").filter(Boolean), stat: stat.trim(), patch };
  }
  /** The text files among `files` whose lines all end without a carriage return. */
  private async unixEnded(repository: string, files: readonly string[]): Promise<string[]> {
    const top = (await checked(repository, ["rev-parse", "--show-toplevel"])).trim();
    const found: string[] = [];
    for (const name of files) {
      const file = join(top, name);
      // A link's target is not the child's to rewrite, and a deleted or new file has nothing to keep.
      if (!(await lstat(file).catch(() => undefined))?.isFile()) continue;
      const bytes = await readFile(file);
      if (!bytes.includes(0) && !bytes.includes("\r\n")) found.push(file);
    }
    return found;
  }
  /** Applies the child's changes to the workspace's files, leaving them uncommitted; refuses on a conflict. */
  async apply(worktree: ChildWorktree, base = worktree.base ?? "HEAD"): Promise<ChildWorktreeDiff> {
    if (worktree.blocked !== undefined) throw new WorktreeError(worktree.blocked);
    if (!existsSync(worktree.repository))
      throw new WorktreeError(`${worktree.repository} is gone; the worktree is kept`);
    if (worktree.cow !== undefined) {
      const diff = await this.diff(worktree);
      if (diff.files.length === 0) return diff;
      await ovnfs(
        ["apply", worktree.cow, "--atomic"],
        worktree.repository,
        this.ovnfsProgram,
      ).catch((error: unknown) => {
        throw new WorktreeError(
          `the child's changes do not apply to the current files (${String(error instanceof Error ? error.message : error).slice(0, 400)}); the copy is kept`,
        );
      });
      return diff;
    }
    const diff = await this.diff(worktree, base);
    if (diff.patch.length === 0) return diff;
    const flags = ["apply", "--whitespace=nowarn"];
    await checked(worktree.repository, [...flags, "--check"], diff.patch).catch(
      (error: unknown) => {
        throw new WorktreeError(
          `the child's changes do not apply to the current files (${String(error instanceof Error ? error.message : error).slice(0, 400)}); the worktree is kept`,
        );
      },
    );
    // Git's line-ending conversion (core.autocrlf, the Windows default) rewrites a whole file.
    // A binary part hides its carriage returns, and none of its bytes may change.
    const unixEnded = /\r|^GIT binary patch$/mu.test(diff.patch)
      ? []
      : await this.unixEnded(worktree.repository, diff.files);
    await checked(worktree.repository, flags, diff.patch);
    for (const file of unixEnded) {
      const text = await readFile(file, "latin1").catch(() => undefined);
      if (text?.includes("\r\n")) await writeFile(file, text.replaceAll("\r\n", "\n"), "latin1");
    }
    return diff;
  }
  async remove(worktree: ChildWorktree): Promise<void> {
    if (worktree.cow !== undefined) {
      await ovnfs(["rm", worktree.cow, "--force"], worktree.repository, this.ovnfsProgram).catch(
        (error: unknown) => {
          if (!(error instanceof CowError)) throw error;
        },
      );
      this.live.delete(worktree.path);
      return;
    }
    await git(worktree.repository, ["worktree", "remove", "--force", worktree.path]);
    await git(worktree.repository, ["branch", "-D", worktree.branch]);
    await git(worktree.repository, ["worktree", "prune"]);
    await rm(checkoutRecord(worktree.path), { force: true });
    this.live.delete(worktree.path);
  }
  /**
   * Run at runtime start: only a linked worktree of this workspace's repository, in the worktree
   * folder, on a branch with the configured prefix and marked by a process that is gone, is
   * touched. Those without unsettled changes are removed with their branch; the rest are
   * returned for the user to Apply or Discard. Anything else, or anything git cannot read, stays.
   * Nothing is staged while looking.
   */
  async sweep(workspace = this.workspace): Promise<ChildWorktreeLeftover[]> {
    const directory = await realpath(this.directory).catch(() => undefined);
    if (directory === undefined) return [];
    const listed = await git(workspace, ["worktree", "list", "--porcelain"]);
    if (listed.code !== 0) return [];
    const blocks = listed.out.split("\n\n");
    // Git for Windows writes `/`: paths are compared in this platform's spelling.
    const checkouts = blocks.flatMap((block) => {
      const listedPath = /^worktree (.+)$/mu.exec(block)?.[1];
      return listedPath === undefined ? [] : [resolve(listedPath)];
    });
    const leftovers: ChildWorktreeLeftover[] = [];
    for (const block of blocks) {
      const lines = block.split("\n");
      const field = (name: string) =>
        lines.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1);
      const listedPath = field("worktree");
      const path = listedPath === undefined ? undefined : resolve(listedPath);
      const branch = field("branch")?.replace(/^refs\/heads\//u, "");
      if (
        path === undefined ||
        branch === undefined ||
        dirname(path) !== directory ||
        !branch.startsWith(this.branchPrefix) ||
        !(await this.abandoned(path))
      )
        continue;
      const found = await this.inspect(
        path.slice(directory.length + 1),
        path,
        branch,
        workspace,
        checkouts,
      ).catch(() => undefined);
      if (found === undefined) continue;
      const { ahead, ...leftover } = found;
      if (leftover.files.length > 0 || ahead > 0) leftovers.push(leftover);
      else if (!this.keepAll)
        await this.remove({
          root: path,
          path,
          branch: leftover.branch,
          repository: leftover.repository,
        });
    }
    return leftovers;
  }
  /** Whether the worktree carries SyPi's marker and the process that wrote it is provably gone. */
  private async abandoned(path: string): Promise<boolean> {
    if (this.live.has(path)) return false;
    const gitDirectory = await git(path, ["rev-parse", "--absolute-git-dir"]);
    if (gitDirectory.code !== 0) return false;
    const pid = Number(
      await readFile(join(gitDirectory.out.trim(), OWNER), "utf8").catch(() => Number.NaN),
    );
    return Number.isInteger(pid) && pid > 0 && (pid === process.pid || !processAlive(pid));
  }
  /**
   * The checkout a left-over applies to: the recorded one, only while `git worktree list` names
   * it. `checkouts` is that list, main checkout first.
   */
  private async target(
    path: string,
    common: string,
    workspace: string,
    checkouts: readonly string[],
  ): Promise<{ readonly repository: string; readonly blocked?: string }> {
    const written = (await readFile(checkoutRecord(path), "utf8").catch(() => "")).replace(
      /\n$/u,
      "",
    );
    const record = written === "" ? "" : resolve(written);
    const refused = (why: string) => ({
      repository: workspace,
      blocked: `${why}, so the child's changes are not applied; the worktree is kept at ${path}`,
    });
    if (record === "") {
      // Made before the checkout was recorded: only a repository with one checkout leaves no doubt.
      const own = checkouts.filter((one) => dirname(one) !== dirname(path));
      return own.length === 1 && own[0] !== undefined && existsSync(own[0])
        ? { repository: own[0] }
        : refused("which checkout the child worked for was not recorded");
    }
    if (existsSync(record)) {
      if (checkouts.includes(record)) return { repository: record };
      // A submodule's or separate git directory's main checkout is listed as the git directory.
      const own = await git(record, ["rev-parse", "--absolute-git-dir"]);
      const shared = resolve(common);
      if (checkouts[0] === shared && resolve(own.out.trim()) === shared)
        return { repository: record };
    }
    return refused(`the checkout the child worked for (${record}) is gone`);
  }
  private async inspect(
    id: string,
    path: string,
    branch: string,
    workspace: string,
    checkouts: readonly string[],
  ) {
    await this.sharesRepository({ path, repository: workspace });
    const common = (
      await checked(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
    ).trim();
    const { repository, blocked } = await this.target(path, common, workspace, checkouts);
    // The branch's oldest reflog entry is where it started; without one, where it left the parent's HEAD.
    const reflog = (await git(path, ["reflog", "show", "--format=%H", branch])).out
      .trim()
      .split("\n");
    const base = reflog.at(-1) || (await checked(workspace, ["merge-base", branch, "HEAD"])).trim();
    const ahead = Number((await checked(path, ["rev-list", "--count", `${base}..HEAD`])).trim());
    // Read-only: the child's index stays as it left it; Apply and Discard stage on the user's say.
    const flags = ["--no-ext-diff", "--no-textconv", "--no-color"];
    const [changed, untracked, stat] = await Promise.all([
      checked(path, ["diff", ...flags, "--name-only", "-z", base]),
      checked(path, ["ls-files", "--others", "--exclude-standard", "-z"]),
      checked(path, ["diff", ...flags, "--stat", base]),
    ]);
    const files = [...changed.split("\0"), ...untracked.split("\0")].filter(Boolean);
    const found = { id, path, branch, repository, base, files, stat: stat.trim(), ahead };
    return blocked === undefined ? found : { ...found, blocked };
  }
}
