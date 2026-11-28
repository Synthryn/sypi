import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { GitError } from "../../git/src/git.ts";
import { applyAction, createBranch, resolveCommit } from "../src/actions.ts";
import { cleanup, fixture, git } from "./helpers.ts";

afterAll(cleanup);
const settings = { mainline: 1, abortOnConflict: true };

it("creates a branch at a commit without moving HEAD", async () => {
  const { workspace, sha } = fixture();
  const head = git(workspace, ["rev-parse", "HEAD"]);
  const hash = await createBranch(workspace, "topic/one", (sha["B"] as string).slice(0, 12));
  expect(hash).toBe(sha["B"]);
  expect(git(workspace, ["rev-parse", "topic/one"])).toBe(sha["B"]);
  expect(git(workspace, ["rev-parse", "HEAD"])).toBe(head);
  expect(git(workspace, ["branch", "--show-current"])).toBe("main");
});

it("refuses a branch that exists, a bad name and an unknown commit", async () => {
  const { workspace, sha } = fixture();
  await expect(createBranch(workspace, "feature", sha["B"] as string)).rejects.toThrow(
    "already exists",
  );
  await expect(createBranch(workspace, "-x", sha["B"] as string)).rejects.toThrow("not a valid");
  await expect(createBranch(workspace, "a b", sha["B"] as string)).rejects.toThrow("not a valid");
  await expect(createBranch(workspace, "ok", "deadbeef")).rejects.toThrow("No commit");
  await expect(createBranch(workspace, " ", sha["B"] as string)).rejects.toThrow(GitError);
});

it("checks out a local branch by name and detaches at a bare commit", async () => {
  const { workspace, sha } = fixture();
  const onBranch = await applyAction(workspace, "checkout", "feature", settings);
  expect(onBranch.ok).toBe(true);
  expect(git(workspace, ["branch", "--show-current"])).toBe("feature");
  const detached = await applyAction(
    workspace,
    "checkout",
    (sha["B"] as string).slice(0, 10),
    settings,
  );
  expect(detached.ok).toBe(true);
  expect(git(workspace, ["branch", "--show-current"])).toBe("");
  expect(git(workspace, ["rev-parse", "HEAD"])).toBe(sha["B"]);
});

it("keeps a checkout that would overwrite local work from happening", async () => {
  const { workspace, sha } = fixture();
  git(workspace, ["switch", "-q", "clash"]);
  git(workspace, ["switch", "-q", "main"]);
  writeFileSync(join(workspace, "renamed.txt"), "local edit\n");
  const result = await applyAction(workspace, "checkout", "clash", settings);
  expect(result.ok).toBe(false);
  expect(git(workspace, ["branch", "--show-current"])).toBe("main");
  expect(git(workspace, ["rev-parse", "HEAD"])).toBe(sha["R"]);
});

it("cherry-picks a commit onto HEAD and reverts a commit with its inverse", async () => {
  const { workspace, sha } = fixture();
  git(workspace, ["switch", "-q", "clash"]);
  const before = git(workspace, ["rev-list", "--count", "HEAD"]);
  const picked = await applyAction(workspace, "cherry-pick", sha["C"] as string, settings);
  expect(picked.ok).toBe(true);
  expect(git(workspace, ["rev-list", "--count", "HEAD"])).toBe(String(Number(before) + 1));
  expect(git(workspace, ["log", "-1", "--format=%s"])).toBe("Start f");
  const reverted = await applyAction(workspace, "revert", "HEAD", settings);
  expect(reverted.ok).toBe(true);
  expect(git(workspace, ["log", "-1", "--format=%s"])).toBe('Revert "Start f"');
});

it("reverts a merge against the mainline the setting names", async () => {
  const { workspace, sha } = fixture();
  const ok = await applyAction(workspace, "revert", sha["M"] as string, settings);
  expect(ok.ok).toBe(true);
  expect(existsSync(join(workspace, "f.txt"))).toBe(false);
});

it("aborts a conflicting cherry-pick so the tree is as it was, or leaves it for the person", async () => {
  const { workspace, sha } = fixture();
  const result = await applyAction(workspace, "cherry-pick", sha["X"] as string, settings);
  expect(result).toMatchObject({ ok: false, aborted: true });
  expect(git(workspace, ["status", "--porcelain"])).toBe("");
  expect(git(workspace, ["rev-parse", "HEAD"])).toBe(sha["R"]);
  const left = await applyAction(workspace, "cherry-pick", sha["X"] as string, {
    mainline: 1,
    abortOnConflict: false,
  });
  expect(left).toMatchObject({ ok: false, aborted: false });
  expect(git(workspace, ["status", "--porcelain"])).not.toBe("");
});

it("refuses names that are not commits", async () => {
  const { workspace } = fixture();
  await expect(resolveCommit(workspace, "nothing-here")).rejects.toThrow("No commit");
  await expect(resolveCommit(workspace, "--upload-pack=x")).rejects.toThrow(GitError);
  await expect(applyAction(workspace, "revert", "nothing-here", settings)).rejects.toThrow(
    "No commit",
  );
});
