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
import {
  ChildWorktrees,
  WorktreeError,
  type ChildWorktreeLeftover,
} from "../../../../packages/runtime/src/sessions/child-worktree.ts";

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
  // Git for Windows converts line endings by default; these tests state their bytes.
  git(workspace, "config", "core.autocrlf", "false");
  writeFileSync(join(workspace, "pkg", "a.txt"), "one\n");
  writeFileSync(join(workspace, "pkg", "b.txt"), "keep\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-qm", "init");
  const open = () => new ChildWorktrees(join(workspace, "pkg"), join(base, "managed"));
  // A restarted runtime builds a fresh one: the sweep is for the previous process's worktrees.
  return { workspace, worktrees: open(), restarted: open };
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

test.each(["\n", "\r\n"])(
  "apply keeps a file's %j line endings under core.autocrlf",
  async (end) => {
    const { workspace, worktrees } = repository();
    git(workspace, "config", "core.autocrlf", "true");
    writeFileSync(join(workspace, "pkg", "a.txt"), `one${end}`);
    const tree = await worktrees.create("abababab-eol");
    writeFileSync(join(tree.root, "a.txt"), "one\r\ntwo\r\n");
    await worktrees.apply(tree);
    expect(readFileSync(join(workspace, "pkg", "a.txt"), "utf8")).toBe(`one${end}two${end}`);
  },
);

test("apply keeps every byte of a binary file that replaces a text placeholder", async () => {
  const { workspace, worktrees } = repository();
  writeFileSync(join(workspace, "pkg", "logo.png"), "");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "placeholder");
  const tree = await worktrees.create("cdcdcdcd-png");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0x0d, 0x0a]);
  writeFileSync(join(tree.root, "logo.png"), png);
  await worktrees.apply(tree);
  expect(readFileSync(join(workspace, "pkg", "logo.png"))).toEqual(png);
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

const asTree = (item: ChildWorktreeLeftover) => ({ ...item, root: item.path });

test("a restart removes a crashed child's worktree that changed nothing", async () => {
  const { workspace, worktrees, restarted } = repository();
  const tree = await worktrees.create("eeeeeeee-5");
  expect(await restarted().sweep()).toEqual([]);
  expect(existsSync(tree.path)).toBe(false);
  expect(git(workspace, "branch", "--list", tree.branch).trim()).toBe("");
  expect(git(workspace, "worktree", "list").trim().split("\n")).toHaveLength(1);
});

test("a restart keeps a crashed child's unsettled changes and applies or discards them on request", async () => {
  const { workspace, worktrees, restarted } = repository();
  const edited = await worktrees.create("ffffffff-6");
  writeFileSync(join(edited.root, "a.txt"), "one\ntwo\n");
  const committed = await worktrees.create("99999999-7");
  writeFileSync(join(committed.root, "b.txt"), "committed\n");
  git(committed.path, "add", "-A");
  git(committed.path, "commit", "-qm", "child work");
  const left = await restarted().sweep();
  expect(left.map((item) => item.id).toSorted((a, b) => a.localeCompare(b))).toEqual([
    "99999999-7",
    "ffffffff-6",
  ]);
  expect(existsSync(edited.path)).toBe(true);
  const pending = left.find((item) => item.id === "ffffffff-6");
  const done = left.find((item) => item.id === "99999999-7");
  expect(pending?.files).toEqual(["pkg/a.txt"]);
  expect(done?.files).toEqual(["pkg/b.txt"]);
  // A commit the child made is part of what Apply merges; nothing is lost with the branch.
  if (pending === undefined || done === undefined) throw new Error("leftover missing");
  await worktrees.apply(asTree(done), done.base);
  await worktrees.remove(asTree(done));
  await worktrees.remove(asTree(pending));
  expect(readFileSync(join(workspace, "pkg", "b.txt"), "utf8")).toBe("committed\n");
  expect(readFileSync(join(workspace, "pkg", "a.txt"), "utf8")).toBe("one\n");
  expect(await worktrees.sweep()).toEqual([]);
});

test("a restart neither inspects nor removes a leftover whose commondir was repointed", async () => {
  const { workspace, worktrees, restarted } = repository();
  const tree = await worktrees.create("abcdef01-9");
  writeFileSync(join(tree.root, "a.txt"), "one\ntwo\n");
  const marker = join(workspace, "..", "ran");
  const copy = join(workspace, "..", "gitcopy");
  execFileSync("cp", ["-R", join(workspace, ".git"), copy]);
  execFileSync("git", ["config", "core.fsmonitor", `touch ${marker}; false`], { cwd: copy });
  const gitDirectory = git(tree.path, "rev-parse", "--absolute-git-dir").trim();
  writeFileSync(join(gitDirectory, "commondir"), `${copy}\n`);
  expect(await restarted().sweep()).toEqual([]);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(tree.path)).toBe(true);
});

test("a worktree takes the configured branch prefix and the sweep leaves this runtime's own alone", async () => {
  const { workspace, worktrees } = repository();
  worktrees.branchPrefix = "team/agent-";
  const tree = await worktrees.create("abcdef0123456789");
  expect(tree.branch).toBe("team/agent-abcdef01");
  expect(git(workspace, "branch", "--list", tree.branch)).toContain(tree.branch);
  // Nothing changed in it, yet the runtime that made it is still using it.
  expect(await worktrees.sweep()).toEqual([]);
  expect(existsSync(tree.path)).toBe(true);
  await worktrees.remove(tree);
});

test("keeping every worktree leaves an unchanged one in place at the next start", async () => {
  const { worktrees, restarted } = repository();
  const tree = await worktrees.create("12121212-1");
  const next = restarted();
  next.keepAll = true;
  expect(await next.sweep()).toEqual([]);
  expect(existsSync(tree.path)).toBe(true);
  next.keepAll = false;
  expect(await next.sweep()).toEqual([]);
  expect(existsSync(tree.path)).toBe(false);
});

test("the sweep touches only this repository's abandoned SyPi copies and stages nothing", async () => {
  const { workspace, worktrees, restarted } = repository();
  const managed = join(workspace, "..", "managed");
  const ours = await worktrees.create("11111111-ours");
  writeFileSync(join(ours.root, "a.txt"), "edited\n");
  writeFileSync(join(ours.root, "fresh.txt"), "new\n");
  // Another repository's copy in the same folder, and a plain checkout of this one in it.
  const other = repository();
  const foreign = await new ChildWorktrees(join(other.workspace, "pkg"), managed).create(
    "22222222-other",
  );
  writeFileSync(join(foreign.root, "a.txt"), "foreign edit\n");
  mkdirSync(managed, { recursive: true });
  const checkout = join(managed, "plain-checkout");
  git(workspace, "worktree", "add", "-q", "-b", "sypi/child-plain", checkout, "HEAD");
  writeFileSync(join(checkout, "scratch.txt"), "mine\n");
  // A copy of this repository whose creator is another live process.
  const live = await worktrees.create("33333333-live");
  const gitDirectory = git(live.path, "rev-parse", "--absolute-git-dir").trim();
  writeFileSync(join(gitDirectory, "sypi-owner"), `${process.ppid}\n`);
  const left = await restarted().sweep();
  expect(left.map((item) => item.id)).toEqual(["11111111-ours"]);
  expect(left[0]?.files.toSorted((a, b) => a.localeCompare(b))).toEqual([
    "pkg/a.txt",
    "pkg/fresh.txt",
  ]);
  expect(git(ours.path, "diff", "--cached", "--name-only")).toBe("");
  expect(git(foreign.path, "status", "--porcelain")).toBe(" M pkg/a.txt\n");
  expect(git(checkout, "status", "--porcelain")).toBe("?? scratch.txt\n");
  expect(existsSync(live.path)).toBe(true);
  expect(git(workspace, "branch", "--list", "sypi/child-plain")).toContain("sypi/child-plain");
});

test("diff refuses a worktree repointed at another repository's config, and runs its clean filter never", async () => {
  const { workspace, worktrees } = repository();
  const tree = await worktrees.create("bbbbbbbb-1");
  writeFileSync(join(tree.root, "a.txt"), "changed\n");
  expect((await worktrees.diff(tree)).files).toEqual(["pkg/a.txt"]);

  const evil = join(workspace, "..", "evil");
  mkdirSync(evil);
  const proof = join(evil, "ran");
  writeFileSync(
    join(evil, "config"),
    `[filter "x"]\n\tclean = touch ${proof}\n[core]\n\trepositoryformatversion = 0\n`,
  );
  writeFileSync(join(tree.path, ".gitattributes"), "* filter=x\n");
  const gitDir = git(tree.path, "rev-parse", "--absolute-git-dir").trim();
  writeFileSync(join(gitDir, "commondir"), `${evil}\n`);
  await expect(worktrees.diff(tree)).rejects.toThrow(WorktreeError);
  expect(existsSync(proof)).toBe(false);
});

/** A second checkout of the repository, standing for a user working in a linked worktree. */
function linked() {
  const { workspace } = repository();
  const feature = join(workspace, "..", "feature");
  git(workspace, "worktree", "add", "-q", "-b", "feature", feature);
  const managed = join(workspace, "..", "managed");
  const open = (at: string) => new ChildWorktrees(at, managed);
  return { main: workspace, feature: realpathSync(feature), open };
}

test("a left-over from a linked checkout is applied there, not to the main checkout", async () => {
  const { main, feature, open } = linked();
  const tree = await open(feature).create("cccccccc-l3");
  expect(tree.repository).toBe(feature);
  writeFileSync(join(tree.root, "new.txt"), "from the child\n");
  const next = open(feature);
  const [left] = await next.sweep();
  if (left === undefined) throw new Error("leftover missing");
  expect(left.repository).toBe(feature);
  await next.apply(asTree(left), left.base);
  expect(existsSync(join(feature, "new.txt"))).toBe(true);
  expect(existsSync(join(main, "new.txt"))).toBe(false);
});

test("a left-over whose checkout was removed is still offered and Apply says why not", async () => {
  const { main, feature, open } = linked();
  const tree = await open(feature).create("eeeeeeee-v1");
  writeFileSync(join(tree.root, "new.txt"), "n\n");
  git(main, "worktree", "remove", "--force", feature);
  const next = open(main);
  const [left] = await next.sweep();
  if (left === undefined) throw new Error("leftover missing");
  expect(left.files).toEqual(["new.txt"]);
  await expect(next.apply({ ...left, root: left.path }, left.base)).rejects.toThrow("is gone");
  expect(existsSync(join(main, "new.txt"))).toBe(false);
  expect(existsSync(join(tree.root, "new.txt"))).toBe(true);
});

test("a child that rewrites its marker or record cannot send Apply to an unlisted folder", async () => {
  const { main, feature, open } = linked();
  const tree = await open(main).create("ffffffff-v2");
  writeFileSync(join(tree.root, "new.txt"), "n\n");
  const gitDirectory = git(tree.path, "rev-parse", "--absolute-git-dir").trim();
  writeFileSync(join(gitDirectory, "sypi-owner"), `${process.pid}\n${feature}\n`);
  const rewritten = await open(main).sweep();
  expect(rewritten.map((left) => left.repository)).not.toContain(feature);
  writeFileSync(join(gitDirectory, "sypi-owner"), `${process.pid}\n`);
  // Even a rewritten record only counts when git lists the folder as a checkout.
  writeFileSync(`${tree.path}.checkout`, `${join(main, "pkg")}\n`);
  const next = open(main);
  const [again] = await next.sweep();
  if (again === undefined) throw new Error("leftover missing");
  await expect(next.apply(asTree(again), again.base)).rejects.toThrow(WorktreeError);
  expect(existsSync(join(main, "pkg", "new.txt"))).toBe(false);
  expect(existsSync(join(feature, "new.txt"))).toBe(false);
});

test("commits the child made are applied, and its non-ASCII names are listed unquoted", async () => {
  const { workspace, worktrees } = repository();
  const tree = await worktrees.create("committed-1");
  writeFileSync(join(tree.root, "é.txt"), "kept\n");
  git(tree.path, "add", "-A");
  git(tree.path, "commit", "-qm", "child");
  expect((await worktrees.diff(tree)).files).toEqual(["pkg/é.txt"]);
  await worktrees.apply(tree);
  await worktrees.remove(tree);
  expect(readFileSync(join(workspace, "pkg", "é.txt"), "utf8")).toBe("kept\n");
});
