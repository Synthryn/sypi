import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { ChildWorktrees, WorktreeError } from "./child-worktree.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
  });

function repository() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sypi-worktree-")));
  directories.push(base);
  const workspace = join(base, "repo");
  mkdirSync(join(workspace, "pkg"), { recursive: true });
  git(base, "init", "-q", "repo");
  writeFileSync(join(workspace, "pkg", "a.txt"), "one\n");
  writeFileSync(join(workspace, "pkg", "b.txt"), "keep\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-qm", "init");
  return {
    workspace,
    worktrees: new ChildWorktrees(join(workspace, "pkg"), join(base, "managed")),
  };
}

test("a worktree is made under the managed directory on its own branch, rooted like the workspace", async () => {
  const { workspace, worktrees } = repository();
  const tree = await worktrees.create("0123456789abcdef");
  expect(tree.path.startsWith(realpathSync(join(workspace, "..", "managed")))).toBe(true);
  expect(tree.root).toBe(join(tree.path, "pkg"));
  expect(readFileSync(join(tree.root, "a.txt"), "utf8")).toBe("one\n");
  expect(git(workspace, "branch", "--list", tree.branch)).toContain(tree.branch);
  await worktrees.remove(tree);
});

test("apply merges only the child's changes into the files and removes the worktree and branch", async () => {
  const { workspace, worktrees } = repository();
  const tree = await worktrees.create("aaaaaaaa-1");
  writeFileSync(join(tree.root, "a.txt"), "one\ntwo\n");
  writeFileSync(join(tree.root, "new.txt"), "fresh\n");
  const diff = await worktrees.diff(tree);
  expect(diff.files.toSorted((a, b) => a.localeCompare(b))).toEqual(["pkg/a.txt", "pkg/new.txt"]);
  expect(diff.stat).toContain("2 files changed");
  expect(readFileSync(join(workspace, "pkg", "a.txt"), "utf8")).toBe("one\n");
  await worktrees.apply(tree);
  await worktrees.remove(tree);
  expect(readFileSync(join(workspace, "pkg", "a.txt"), "utf8")).toBe("one\ntwo\n");
  expect(readFileSync(join(workspace, "pkg", "new.txt"), "utf8")).toBe("fresh\n");
  expect(readFileSync(join(workspace, "pkg", "b.txt"), "utf8")).toBe("keep\n");
  expect(existsSync(tree.path)).toBe(false);
  expect(git(workspace, "branch", "--list", tree.branch).trim()).toBe("");
  // The merge is left uncommitted for the person to review.
  expect(git(workspace, "log", "--oneline")).not.toContain("child");
});

test("discard drops the worktree and branch and leaves the files untouched", async () => {
  const { workspace, worktrees } = repository();
  const tree = await worktrees.create("bbbbbbbb-2");
  writeFileSync(join(tree.root, "a.txt"), "child edit\n");
  await worktrees.remove(tree);
  expect(existsSync(tree.path)).toBe(false);
  expect(git(workspace, "branch", "--list", tree.branch).trim()).toBe("");
  expect(readFileSync(join(workspace, "pkg", "a.txt"), "utf8")).toBe("one\n");
  expect(git(workspace, "worktree", "list").trim().split("\n")).toHaveLength(1);
});

test("a change that no longer applies is refused and the worktree is kept", async () => {
  const { workspace, worktrees } = repository();
  const tree = await worktrees.create("cccccccc-3");
  writeFileSync(join(tree.root, "a.txt"), "child\n");
  writeFileSync(join(workspace, "pkg", "a.txt"), "someone else\n");
  await expect(worktrees.apply(tree)).rejects.toBeInstanceOf(WorktreeError);
  expect(existsSync(tree.path)).toBe(true);
  expect(readFileSync(join(workspace, "pkg", "a.txt"), "utf8")).toBe("someone else\n");
  await worktrees.remove(tree);
});

test("a workspace that is not a repository refuses isolation", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sypi-worktree-none-")));
  directories.push(base);
  await expect(
    new ChildWorktrees(base, join(base, "managed")).create("dddddddd-4"),
  ).rejects.toBeInstanceOf(WorktreeError);
});
