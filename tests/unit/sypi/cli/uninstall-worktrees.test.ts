import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { run } from "../../../../apps/sypi/src/cli/uninstall.ts";
import { harness } from "./support.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args],
    {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env["PATH"], HOME: cwd },
    },
  ).trim();

/** A repository with worktrees the way the runtime makes them: `sypi-owner` holds the pid of the session. */
function scene(owner: (name: string) => string | undefined) {
  const root = mkdtempSync(join(tmpdir(), "sypi-uninstall-wt-"));
  temporaryRoots.push(root);
  const repo = join(root, "repo");
  const base = join(root, "worktrees");
  const home = join(root, "home");
  mkdirSync(join(home, "state"), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, "config"));
  writeFileSync(join(home, "config", "settings.toml"), `[subagents]\nworktreeBase = "${base}"\n`);
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "start");
  const add = (name: string, branch: string): string => {
    const path = join(base, name);
    git(repo, "worktree", "add", "-q", "-b", branch, path);
    const pid = owner(name);
    if (pid !== undefined)
      writeFileSync(join(git(path, "rev-parse", "--absolute-git-dir"), "sypi-owner"), pid);
    return path;
  };
  const io = harness({ env: { SYPI_HOME: home, HOME: join(root, "user") } });
  const deps = {
    keychain: () => undefined,
    tmp: join(root, "tmp"),
    checkout: join(root, "program"),
    ovnfs: () => Promise.reject(new Error("no ovnfs in this test")),
  };
  return { repo, home, add, io, deps };
}

const branches = (repo: string): string[] =>
  git(repo, "branch", "--format=%(refname:short)").split("\n").toSorted();

describe("sypi --uninstall and child-agent worktrees", () => {
  it("removes clean marked worktrees and their branches, keeps changed and unmarked ones", async () => {
    // pid 1 is always alive and not this process: a worktree a running session owns.
    const { repo, add, io, deps } = scene((name) =>
      name === "foreign" ? undefined : name === "live" ? "1\n" : `${process.pid}\n`,
    );
    const clean = add("clean", "sypi/child-clean");
    const dirty = add("dirty", "sypi/child-dirty");
    writeFileSync(join(dirty, "work.txt"), "unsaved");
    const ahead = add("ahead", "sypi/child-ahead");
    git(ahead, "commit", "-q", "--allow-empty", "-m", "result");
    const foreign = add("foreign", "sypi/child-foreign");
    const live = add("live", "sypi/child-live");
    const other = add("other", "feature");

    expect(await run([], io, deps)).toBe(0);
    const listed = io.text();
    expect(listed).toContain(`git worktree  ${clean}  (branch sypi/child-clean)`);
    expect(listed).toContain(`changed git worktree, kept  ${dirty}`);
    expect(listed).toContain(`changed git worktree, kept  ${ahead}`);
    for (const path of [foreign, live, other]) expect(listed).not.toContain(path);

    expect(await run(["--apply", "--confirm", "uninstall"], io, deps)).toBe(0);
    expect(existsSync(clean)).toBe(false);
    for (const path of [dirty, ahead, foreign, live, other]) expect(existsSync(path)).toBe(true);
    expect(branches(repo)).toEqual(
      [
        "feature",
        "main",
        "sypi/child-ahead",
        "sypi/child-dirty",
        "sypi/child-foreign",
        "sypi/child-live",
      ].toSorted(),
    );
  });

  it("refuses when a changed worktree lies inside the home it would delete", async () => {
    const { home, repo, io, deps } = scene(() => `${process.pid}\n`);
    const path = join(home, "state", "worktrees", "dirty");
    git(repo, "worktree", "add", "-q", "-b", "sypi/child-dirty", path);
    writeFileSync(
      join(git(path, "rev-parse", "--absolute-git-dir"), "sypi-owner"),
      `${process.pid}\n`,
    );
    writeFileSync(join(path, "work.txt"), "unsaved");
    expect(await run(["--apply", "--confirm", "uninstall"], io, deps)).toBe(1);
    expect(io.stderr.join("")).toContain(path);
    expect(existsSync(join(path, "work.txt"))).toBe(true);
    expect(existsSync(home)).toBe(true);
  });
});
