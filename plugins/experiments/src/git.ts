import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import type { Configuration } from "./config.ts";

/** A refusal before anything changed. */
export class Refusal extends Error {}

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), ".cargo/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

/** The environment git and the benchmark get: a fixed one, so the runtime's own variables are not handed on. */
export function benchEnv(workspace: string, config: Configuration): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [
      join(workspace, "node_modules", ".bin"),
      ...config.path,
      dirname(process.execPath),
      process.env["PATH"],
      ...DEFAULT_PATH,
    ]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    GIT_TERMINAL_PROMPT: "0",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

export interface Change {
  readonly path: string;
  /** `??` untracked, `A` added to the index, `D` deleted, anything else modified. */
  readonly kind: "untracked" | "added" | "deleted" | "modified";
}

/** The repository the experiments work in: git commands run at its top folder. */
export class Repo {
  private constructor(
    readonly root: string,
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  static async open(workspace: string, config: Configuration): Promise<Repo> {
    const env = benchEnv(workspace, config);
    const probe = new Repo(workspace, env);
    let root: string;
    try {
      root = (await probe.git(["rev-parse", "--show-toplevel"])).trim();
    } catch {
      throw new Refusal(
        "This workspace is not a git repository: experiments need one to keep or revert changes.",
      );
    }
    const repo = new Repo(root, env);
    try {
      await repo.git(["rev-parse", "--verify", "HEAD"]);
    } catch {
      throw new Refusal(
        "The repository has no commit yet: make one so there is a baseline to return to.",
      );
    }
    return repo;
  }

  git(args: readonly string[]): Promise<string> {
    const { promise, resolve: done, reject } = Promise.withResolvers<string>();
    execFile(
      "git",
      ["-c", "core.quotepath=off", ...args],
      { cwd: this.root, env: this.env, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.trim() || error.message));
        else done(stdout);
      },
    );
    return promise;
  }

  async head(): Promise<string> {
    return (await this.git(["rev-parse", "--short=10", "HEAD"])).trim();
  }

  async branch(): Promise<string> {
    return (await this.git(["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  }

  /** Every uncommitted path: tracked changes and untracked files that are not ignored. */
  async changes(): Promise<Change[]> {
    const raw = await this.git(["status", "--porcelain=v1", "-z", "-uall", "--no-renames"]);
    return raw
      .split("\0")
      .filter((entry) => entry.length > 3)
      .map((entry): Change => {
        const code = entry.slice(0, 2);
        const path = entry.slice(3);
        if (code === "??") return { path, kind: "untracked" };
        if (code.includes("D")) return { path, kind: "deleted" };
        return { path, kind: code.includes("A") ? "added" : "modified" };
      });
  }

  async untracked(): Promise<string[]> {
    return (await this.changes()).filter((c) => c.kind === "untracked").map((c) => c.path);
  }

  /** Commits exactly these paths; returns the new short commit id. */
  async commit(paths: readonly string[], message: string, skipHooks: boolean): Promise<string> {
    await this.git(["add", "-A", "--", ...paths]);
    await this.git(["commit", "-q", ...(skipHooks ? ["--no-verify"] : []), "-m", message]);
    return this.head();
  }

  /** Puts these paths back as the last commit has them; new files are removed. */
  async revert(changes: readonly Change[]): Promise<void> {
    const tracked = changes.filter((c) => c.kind === "modified" || c.kind === "deleted");
    const added = changes.filter((c) => c.kind === "added");
    if (tracked.length > 0)
      await this.git(["checkout", "HEAD", "--", ...tracked.map((c) => c.path)]);
    if (added.length > 0) await this.git(["rm", "-f", "-q", "--", ...added.map((c) => c.path)]);
    for (const change of changes.filter((c) => c.kind === "untracked")) {
      const target = resolve(this.root, change.path);
      // Paths come from git, but a deletion must never leave the repository.
      if (target.startsWith(this.root + sep)) await rm(target, { force: true });
    }
  }
}
