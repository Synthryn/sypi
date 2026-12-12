import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configure } from "../src/config.ts";
import { runTool } from "../src/git.ts";
import { repoFor, worktreeCommand } from "../src/worktree.ts";
import { makeRepo, sh, type TestRepo } from "../../../tests/helpers/git-repo.ts";

let repo: TestRepo;
beforeEach(() => {
  repo = makeRepo();
});
afterEach(() => {
  configure(null);
  repo.remove();
  rmSync(`${repo.root}-wt`, { recursive: true, force: true });
});

describe("/wt", () => {
  it("creates a real worktree beside the repository, lists it, and removes it", async () => {
    const made = await worktreeCommand(repo.root, "new feat/x");
    const path = join(`${repo.root}-wt`, "feat-x");
    expect(made).toContain(path);
    expect(existsSync(join(path, "a.txt"))).toBe(true);
    expect(sh(path, "branch", "--show-current").trim()).toBe("feat/x");
    const listed = await worktreeCommand(repo.root, "");
    expect(listed).toContain("main");
    expect(listed).toContain(`feat/x  ${path}`);

    await worktreeCommand(repo.root, "rm feat/x");
    expect(existsSync(path)).toBe(false);
    expect(sh(repo.root, "branch", "--list", "feat/x")).toContain("feat/x");
  });

  it("refuses the main checkout, odd names and a dirty worktree", async () => {
    await expect(worktreeCommand(repo.root, "rm main")).rejects.toThrow(/No linked worktree/u);
    await expect(worktreeCommand(repo.root, "new --force")).rejects.toThrow(/Use \/wt/u);
    await worktreeCommand(repo.root, "new dirty");
    const path = join(`${repo.root}-wt`, "dirty");
    writeFileSync(join(path, "a.txt"), "changed\n");
    await expect(worktreeCommand(repo.root, "rm dirty")).rejects.toThrow(/./u);
    expect(existsSync(path)).toBe(true);
  });
});

const parent = () => realpathSync(mkdtempSync(join(tmpdir(), "sypi-parent-")));
const child = (root: string, name: string) => {
  const dir = join(root, name);
  mkdirSync(dir);
  sh(dir, "init", "-q", "-b", "main");
  return dir;
};

describe("childRepoDiscovery", () => {
  it("adopts the single child repository, and git tools run there", async () => {
    const root = parent();
    try {
      const only = child(root, "app");
      mkdirSync(join(root, "docs"));
      expect(await repoFor(root)).toBe(only);
      expect(
        (await runTool(await repoFor(root), "git.branch", { mode: "current" })).text,
      ).toContain("main");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses with two child repositories, and does nothing when switched off", async () => {
    const root = parent();
    try {
      child(root, "app");
      child(root, "lib");
      await expect(repoFor(root)).rejects.toThrow(/several git repositories \(app, lib\)/u);
      configure({ childRepoDiscovery: false });
      expect(await repoFor(root)).toBe(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves a folder inside a repository alone", async () => {
    expect(await repoFor(repo.root)).toBe(repo.root);
  });
});
