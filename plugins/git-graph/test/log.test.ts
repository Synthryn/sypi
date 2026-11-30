import { afterAll, expect, it } from "vitest";
import { GitError } from "../../git/src/git.ts";
import { age, parseLog, readBranches, readCommit, readLog } from "../src/log.ts";
import { cleanup, fixture, git } from "./helpers.ts";

afterAll(cleanup);
const base = { range: "", author: "", path: "", skip: 0, limit: 50 };

it("lists every branch newest first with parents and refs", async () => {
  const { workspace, sha } = fixture();
  const { commits, more } = await readLog(workspace, base, "all");
  expect(more).toBe(false);
  expect(commits.map((c) => c.subject).toSorted()).toEqual(
    [
      "Add a",
      "Add b",
      "Change b",
      "Edit a elsewhere",
      "Grow f",
      "Merge feature",
      "Rename a and add logo",
      "Start f",
    ].toSorted(),
  );
  expect(commits[0]?.subject).toBe("Edit a elsewhere");
  const merge = commits.find((c) => c.hash === sha["M"]);
  expect(merge?.parents).toEqual([sha["E"], sha["D"]]);
  const head = commits.find((c) => c.hash === sha["R"]);
  expect(head?.refs).toEqual([{ name: "main", kind: "branch", current: true }]);
  expect(commits.find((c) => c.hash === sha["B"])?.refs).toEqual([
    { name: "v1", kind: "tag", current: false },
  ]);
  expect(commits.find((c) => c.hash === sha["D"])?.refs[0]?.name).toBe("feature");
});

it("puts children before parents", async () => {
  const { workspace } = fixture();
  const { commits } = await readLog(workspace, base, "all");
  const at = new Map(commits.map((c, i) => [c.hash, i]));
  const edges = commits.flatMap((c) => c.parents.map((p) => [c.hash, p] as const));
  expect(edges.length).toBeGreaterThan(0);
  for (const [child, parent] of edges)
    expect(at.get(parent)).toBeGreaterThan(at.get(child) as number);
});

it("filters by author, path and branch", async () => {
  const { workspace } = fixture();
  const bob = await readLog(workspace, { ...base, author: "BOB" }, "all");
  expect(bob.commits.map((c) => c.subject).toSorted()).toEqual(["Grow f", "Start f"]);
  const path = await readLog(workspace, { ...base, path: "f.txt" }, "all");
  expect(path.commits.map((c) => c.subject).toSorted()).toEqual(["Grow f", "Start f"]);
  const feature = await readLog(workspace, { ...base, range: "feature" }, "all");
  expect(feature.commits.map((c) => c.subject)).toEqual(["Grow f", "Start f", "Add b", "Add a"]);
  const head = await readLog(workspace, base, "head");
  expect(head.commits.some((c) => c.subject === "Edit a elsewhere")).toBe(false);
  const range = await readLog(workspace, { ...base, range: "main..clash" }, "all");
  expect(range.commits.map((c) => c.subject)).toEqual(["Edit a elsewhere"]);
});

it("keeps a path-filtered history connected through rewritten parents", async () => {
  const { workspace } = fixture();
  const { commits } = await readLog(workspace, { ...base, path: "src/b.ts" }, "all");
  const hashes = new Set(commits.map((c) => c.hash));
  expect(commits.map((c) => c.subject)).toEqual(["Change b", "Add b"]);
  const parents = commits[0]?.parents ?? [];
  expect(parents.length).toBeGreaterThan(0);
  expect(parents.every((p) => hashes.has(p))).toBe(true);
});

it("pages with skip and reports whether more follow", async () => {
  const { workspace } = fixture();
  const first = await readLog(workspace, { ...base, limit: 3 }, "all");
  expect(first.commits).toHaveLength(3);
  expect(first.more).toBe(true);
  const rest = await readLog(workspace, { ...base, limit: 3, skip: 6 }, "all");
  expect(rest.commits).toHaveLength(2);
  expect(rest.more).toBe(false);
});

it("refuses option-looking ranges and paths outside the workspace", async () => {
  const { workspace } = fixture();
  await expect(readLog(workspace, { ...base, range: "--all" }, "all")).rejects.toThrow(GitError);
  await expect(readLog(workspace, { ...base, range: "--output=x" }, "all")).rejects.toThrow(
    GitError,
  );
  await expect(readLog(workspace, { ...base, path: "../x" }, "all")).rejects.toThrow(GitError);
});

it("treats an author that looks like an option as text", async () => {
  const { workspace } = fixture();
  const { commits } = await readLog(workspace, { ...base, author: "--all" }, "all");
  expect(commits).toEqual([]);
});

it("reads an empty repository as no commits", async () => {
  const { workspace } = fixture();
  const empty = `${workspace}-empty`;
  git(workspace, ["init", "-q", empty]);
  expect((await readLog(empty, base, "all")).commits).toEqual([]);
  expect((await readLog(empty, base, "head")).commits).toEqual([]);
});

it("reads a commit with its message body and the local branches by recency", async () => {
  const { workspace, sha } = fixture();
  const commit = await readCommit(workspace, sha["B"] as string);
  expect(commit.body).toBe("It explains the module.");
  expect(commit.subject).toBe("Add b");
  const branches = await readBranches(workspace, 10);
  expect(branches.find((b) => b.current)?.name).toBe("main");
  expect(branches.map((b) => b.name).toSorted()).toEqual(["clash", "feature", "main"]);
  expect(await readBranches(workspace, 0)).toEqual([]);
});

it("parses decorations of every kind", () => {
  const record = `\x01${"a".repeat(40)}\0\0n\0e\x001\0HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main, refs/heads/x/y\0s\n`;
  expect(parseLog(record)[0]?.refs).toEqual([
    { name: "main", kind: "branch", current: true },
    { name: "v1", kind: "tag", current: false },
    { name: "origin/main", kind: "remote", current: false },
    { name: "x/y", kind: "branch", current: false },
  ]);
});

it("writes ages as the style asks", () => {
  expect(age(1000, 1030, "relative")).toBe("just now");
  expect(age(0, 3 * 3600 + 5, "relative")).toBe("3h ago");
  expect(age(0, 2 * 86_400, "relative")).toBe("2d ago");
  expect(age(0, 40 * 86_400, "relative")).toBe("1mo ago");
  expect(age(1_700_000_000, 0, "date")).toBe("2023-11-14");
});
