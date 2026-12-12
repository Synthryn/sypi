import { chmodSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { commitGroups, readChanges } from "../src/split-apply.ts";
import { checkPlan, mergeUp, move, parsePlan, splitLast, type Group } from "../src/split.ts";
import { makeRepo, sh, write, type TestRepo } from "../../../tests/helpers/git-repo.ts";

const byNumber = (a: number, b: number) => a - b;

let repo: TestRepo | undefined;
afterEach(() => repo?.remove());
const fresh = () => (repo = makeRepo());
const group = (message: string, units: number[]): Group => ({ message, units, open: false });
const log = (root: string) => sh(root, "log", "--format=%s").trim().split("\n");
const files = (root: string, rev: string) =>
  sh(root, "show", "--name-only", "--format=", rev).trim().split("\n").sort();
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

it("turns 3 unrelated changes into 3 commits in order and leaves the tree as it was", async () => {
  const { root } = fresh();
  write(root, "a.txt", "one\nTWO\nthree\n");
  write(root, "src/b.txt", "alpha\nbeta\n");
  write(root, "c.txt", "brand new\n");
  const before = sh(root, "status", "--porcelain");
  const changes = await readChanges(root);
  expect(changes.units.map((unit) => unit.path)).toEqual(["a.txt", "c.txt", "src/b.txt"]);
  const groups = [
    group("feat: add c", [1]),
    group("fix(a): shout two", [0]),
    group("chore: grow b", [2]),
  ];
  const done = await commitGroups(root, changes, groups);
  expect(done).toEqual(["feat: add c", "fix(a): shout two", "chore: grow b"]);
  expect(log(root).slice(0, 3)).toEqual(["chore: grow b", "fix(a): shout two", "feat: add c"]);
  expect(files(root, "HEAD~2")).toEqual(["c.txt"]);
  expect(files(root, "HEAD~1")).toEqual(["a.txt"]);
  expect(files(root, "HEAD")).toEqual(["src/b.txt"]);
  expect(sh(root, "status", "--porcelain")).toBe("");
  expect(before).not.toBe("");
  expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("one\nTWO\nthree\n");
});

it("commits partial hunks of one file across two commits, either order", async () => {
  const { root } = fresh();
  write(root, "long.txt", lines(40));
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "chore: long");
  const edited = lines(40)
    .replace("line 2\n", "line 2 changed\nextra\n")
    .replace("line 20\n", "")
    .replace("line 38\n", "line 38\nadded after\n");
  write(root, "long.txt", edited);
  for (const order of [
    [[0, 2], [1]],
    [[1], [0, 2]],
    [[2], [0], [1]],
  ] as number[][][]) {
    sh(root, "reset", "-q", "--hard", "HEAD");
    write(root, "long.txt", edited);
    const changes = await readChanges(root);
    expect(changes.units).toHaveLength(3);
    const groups = order.map((ids, at) => group(`feat: part ${at + 1}`, ids));
    await commitGroups(root, changes, groups);
    expect(sh(root, "status", "--porcelain")).toBe("");
    expect(readFileSync(join(root, "long.txt"), "utf8")).toBe(edited);
    expect(sh(root, "diff", "HEAD")).toBe("");
    expect(sh(root, "show", "--format=", "HEAD~1", "--stat").trim()).not.toBe("");
    sh(root, "reset", "-q", "--hard", `HEAD~${order.length}`);
  }
});

it("keeps a lockfile with its manifest and refuses separating them", async () => {
  const { root } = fresh();
  write(root, "package.json", '{"name":"x"}\n');
  write(root, "package-lock.json", '{"lock":0}\n');
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "chore: pkg");
  write(root, "package.json", '{"name":"x","dependencies":{"y":"1"}}\n');
  write(root, "package-lock.json", '{"lock":1}\n');
  write(root, "a.txt", "one\nTWO\nthree\n");
  const { units } = await readChanges(root);
  const id = (path: string) => units.find((unit) => unit.path === path)?.id ?? -1;
  const model = JSON.stringify({
    commits: [
      { type: "fix", subject: "shout", units: [`u${id("a.txt")}`, `u${id("package-lock.json")}`] },
      { type: "build", subject: "add y", units: [`u${id("package.json")}`] },
    ],
  });
  const plan = parsePlan(units, model);
  expect(plan[0]?.units).toEqual([id("a.txt")]);
  expect(plan[1]?.units.toSorted(byNumber)).toEqual(
    [id("package-lock.json"), id("package.json")].toSorted(byNumber),
  );
  expect(() =>
    checkPlan(units, [
      group("fix: shout", [id("a.txt"), id("package-lock.json")]),
      group("build: add y", [id("package.json")]),
    ]),
  ).toThrow("must be committed together with its manifest");
  await commitGroups(root, { units, digest: (await readChanges(root)).digest }, plan);
  expect(files(root, "HEAD")).toEqual(["package-lock.json", "package.json"]);
});

it("refuses proposals with unassigned or duplicate units and bad subjects", async () => {
  const { root } = fresh();
  write(root, "a.txt", "one\nTWO\nthree\n");
  write(root, "c.txt", "new\n");
  const { units } = await readChanges(root);
  const ok = { type: "feat", subject: "x" };
  const plan = (commits: unknown[]) => () => parsePlan(units, JSON.stringify({ commits }));
  expect(plan([{ ...ok, units: ["u0"] }])).toThrow("is in no commit");
  expect(
    plan([
      { ...ok, units: ["u0", "u1"] },
      { ...ok, units: ["u1"] },
    ]),
  ).toThrow("is in commit 1 and commit 2");
  expect(
    plan([
      { ...ok, units: ["u0", "u1"] },
      { ...ok, units: [] },
    ]),
  ).toThrow("has no changes");
  expect(plan([{ ...ok, units: ["u0", "u1", "u9"] }])).toThrow("unknown change u9");
  expect(plan([{ type: "wip", subject: "x", units: ["u0", "u1"] }])).toThrow(
    "not a Conventional Commit type",
  );
  expect(plan([{ type: "feat", subject: "x".repeat(80), units: ["u0", "u1"] }])).toThrow("over 72");
  expect(() => checkPlan(units, [group("update stuff", [0, 1])])).toThrow(
    "not a Conventional Commit header",
  );
  expect(() => checkPlan(units, [group(`feat: ${"y".repeat(70)}`, [0, 1])])).toThrow("over 72");
  expect(plan([{ ...ok, units: ["u0", "u1"] }])()).toHaveLength(1);
});

it("restores the index and removes earlier commits when a later one fails", async () => {
  const { root } = fresh();
  write(root, "a.txt", "one\nTWO\nthree\n");
  write(root, "c.txt", "new\n");
  sh(root, "add", "c.txt"); // a partly staged index must come back exactly
  const index = readFileSync(join(root, ".git/index"));
  const head = sh(root, "rev-parse", "HEAD");
  const changes = await readChanges(root);
  const hook = join(root, ".git/hooks/commit-msg");
  write(
    root,
    ".git/hooks/commit-msg",
    "#!/bin/sh\ngrep -q 'fix' \"$1\" && { echo 'no fix commits' >&2; exit 1; }\nexit 0\n",
  );
  chmodSync(hook, 0o755);
  await expect(
    commitGroups(root, changes, [group("feat: add c", [1]), group("fix: shout", [0])]),
  ).rejects.toThrow(/no fix commits[\s\S]*Nothing was kept: 1 earlier commit was undone/u);
  expect(sh(root, "rev-parse", "HEAD")).toBe(head);
  expect(readFileSync(join(root, ".git/index")).equals(index)).toBe(true);
  expect(sh(root, "status", "--porcelain")).toBe(" M a.txt\nA  c.txt\n");
  rmSync(hook);
  // git failing to apply a later patch (a hook emptied the index entry) fails the same way
  write(
    root,
    ".git/hooks/pre-commit",
    "#!/bin/sh\n[ -f .git/ran ] || { touch .git/ran; git rm -q --cached a.txt; }\n",
  );
  chmodSync(join(root, ".git/hooks/pre-commit"), 0o755);
  await expect(
    commitGroups(root, changes, [group("feat: add c", [1]), group("fix: shout", [0])]),
  ).rejects.toThrow(/git could not stage[\s\S]*Nothing was kept: 1 earlier commit was undone/u);
  expect(sh(root, "rev-parse", "HEAD")).toBe(head);
  expect(readFileSync(join(root, ".git/index")).equals(index)).toBe(true);
  rmSync(join(root, ".git/hooks/pre-commit"));
  // a patch git cannot apply fails the same way
  rmSync(join(root, "a.txt"));
  await expect(
    commitGroups(root, changes, [group("feat: add c", [1]), group("fix: shout", [0])]),
  ).rejects.toThrow("working tree changed");
  expect(readFileSync(join(root, ".git/index")).equals(index)).toBe(true);
});

it("refuses when the working tree moved after the proposal, and edits groups", async () => {
  const { root } = fresh();
  write(root, "a.txt", "one\nTWO\nthree\n");
  write(root, "c.txt", "new\n");
  const changes = await readChanges(root);
  write(root, "c.txt", "newer\n");
  await expect(commitGroups(root, changes, [group("feat: all", [0, 1])])).rejects.toThrow(
    "changed after the proposal",
  );
  const groups = [group("feat: a", [0]), group("feat: b", [1]), group("feat: c", [2, 3])];
  move(groups, 2, -1);
  expect(groups.map((g) => g.message)).toEqual(["feat: a", "feat: c", "feat: b"]);
  mergeUp(groups, 1);
  expect(groups[0]?.units).toEqual([0, 2, 3]);
  splitLast(groups, 0);
  expect(groups.map((g) => g.units)).toEqual([[0, 2], [3], [1]]);
});
