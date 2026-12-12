import { chmodSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { commitGroups, readChanges } from "../src/split-apply.ts";
import type { Group } from "../src/split.ts";
import { makeRepo, sh, write, type TestRepo } from "../../../tests/helpers/git-repo.ts";

let repo: TestRepo | undefined;
afterEach(() => repo?.remove());
const group = (message: string, units: number[]): Group => ({ message, units, open: false });
const hook = (root: string, name: string, body: string) => {
  write(root, `.git/hooks/${name}`, `#!/bin/sh\n${body}\n`);
  chmodSync(join(root, ".git/hooks", name), 0o755);
};
const setup = async () => {
  repo = makeRepo();
  const { root } = repo;
  write(root, "a.txt", "one\nTWO\nthree\n");
  write(root, "c.txt", "new\n");
  sh(root, "add", "c.txt");
  const index = readFileSync(join(root, ".git/index"));
  return { root, index, changes: await readChanges(root) };
};
const plan = [group("feat: add c", [1]), group("fix: shout", [0])];
/** A plain `git commit` now must not commit the undo of the commits that stay. */
const expectIndexMatchesKeptCommits = (root: string) => {
  const status = sh(root, "status", "--porcelain");
  expect(status).toContain(" M a.txt");
  expect(status).not.toContain("c.txt");
};

it("never drops a commit a hook made, says so, and resets the index to what stays", async () => {
  const { root, changes } = await setup();
  hook(
    root,
    "post-commit",
    "[ -f .git/made ] || { touch .git/made; git commit -q --allow-empty -m 'chore: from hook'; }",
  );
  await expect(commitGroups(root, changes, plan)).rejects.toThrow(/HEAD moved[\s\S]*not undone/iu);
  const subjects = sh(root, "log", "--format=%s").trim().split("\n");
  expect(subjects).toContain("chore: from hook");
  expect(subjects).toContain("feat: add c");
  expectIndexMatchesKeptCommits(root);
});

it("resets the index to the kept commits when the branch cannot be rewound", async () => {
  const { root, changes } = await setup();
  hook(
    root,
    "commit-msg",
    "grep -q fix \"$1\" && { touch .git/refs/heads/main.lock; echo 'no fix commits' >&2; exit 1; }\nexit 0",
  );
  await expect(commitGroups(root, changes, plan)).rejects.toThrow(
    /no fix commits[\s\S]*not undone/iu,
  );
  expectIndexMatchesKeptCommits(root);
});

it("refuses to rewind when the checkout moved to another branch", async () => {
  const { root, index, changes } = await setup();
  hook(
    root,
    "commit-msg",
    "grep -q fix \"$1\" && { git symbolic-ref HEAD refs/heads/other; echo 'no fix commits' >&2; exit 1; }\nexit 0",
  );
  await expect(commitGroups(root, changes, plan)).rejects.toThrow(/branch[\s\S]*not undone/iu);
  expect(sh(root, "log", "--format=%s", "main").trim().split("\n")).toContain("feat: add c");
  expect(readFileSync(join(root, ".git/index")).equals(index)).toBe(true);
});
