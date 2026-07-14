import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { projectDir } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, { parseReviewArgs, truncateDiff } from "./index.ts";

function shadowGit(shadow: string, project: string, args: string[]): string {
  return execFileSync(
    "git",
    ["-C", project, "--git-dir", shadow, "--work-tree", project, ...args],
    { encoding: "utf8" },
  ).trim();
}

function commitOf(result: { details?: unknown }): string {
  const details = result.details as { commit?: string } | undefined;
  const commit = details?.commit;
  if (commit === undefined) throw new Error("expected a commit in tool details");
  return commit;
}

describe("jardopi-checkpoint", () => {
  let h: Harness;
  let project: string;
  let shadow: string;

  beforeEach(async () => {
    project = mkdtempSync(join(tmpdir(), "jardopi-checkpoint-proj-"));
    writeFileSync(join(project, "a.txt"), "one\n");
    h = createHarness({ cwd: project });
    shadow = projectDir("checkpoints", project);
    await h.load(extension);
  });

  it("snapshot commits to the shadow repo and never creates .git in the project", async () => {
    const result = await h.callTool("checkpoint", { op: "snapshot" });
    expect(result.isError).not.toBe(true);
    const commit = commitOf(result);
    expect(shadowGit(shadow, project, ["rev-parse", "HEAD"])).toBe(commit);
    expect(existsSync(join(project, ".git"))).toBe(false);
    expect(existsSync(join(shadow, "HEAD"))).toBe(true);
    expect(shadow.startsWith(join(h.home, "jardopi", "checkpoints"))).toBe(true);
  });

  it("snapshots changes, dedups when the tree is unchanged", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    writeFileSync(join(project, "a.txt"), "two\n");
    const second = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    expect(second).not.toBe(first);
    const third = await h.callTool("checkpoint", { op: "snapshot" });
    expect(third.isError).not.toBe(true);
    expect(third.content[0]?.text).toContain("no changes");
    expect(shadowGit(shadow, project, ["rev-list", "--count", "HEAD"])).toBe("2");
  });

  it("list shows checkpoints newest first as `index shortid subject`", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });
    const result = await h.callTool("checkpoint", { op: "list" });
    const lines = (result.content[0]?.text ?? "").split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^0 {2}[0-9a-f]{7,} {2}checkpoint \(manual\)$/);
    expect(lines[1]).toMatch(/^1 {2}[0-9a-f]{7,} {2}checkpoint \(manual\)$/);
  });

  it("restore mode:files reverts the working tree by commit id and by index", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });

    const byId = await h.callTool("checkpoint", { op: "restore", mode: "files", ref: first });
    expect(byId.isError).not.toBe(true);
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");

    writeFileSync(join(project, "a.txt"), "two\n");
    const byIndex = await h.callTool("checkpoint", { op: "restore", mode: "files", ref: "1" });
    expect(byIndex.isError).not.toBe(true);
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
    expect(existsSync(join(project, ".git"))).toBe(false);
  });

  it("restore mode:conversation reports the mapped session entry without crashing", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    h.entries.push({
      type: "custom",
      customType: "jardopi.checkpoint",
      data: { commit: first, trigger: "manual", entryId: "entry-42" },
    });
    const result = await h.callTool("checkpoint", {
      op: "restore",
      mode: "conversation",
      ref: first,
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("entry-42");
  });

  it("restore mode:both restores files and reports the conversation mapping", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });
    const result = await h.callTool("checkpoint", { op: "restore", mode: "both", ref: first });
    expect(result.isError).not.toBe(true);
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
    expect(result.content[0]?.text).toContain("files: restored");
    expect(result.content[0]?.text).toContain("conversation:");
  });

  it("restore requires mode and ref, rejects unknown refs", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    expect((await h.callTool("checkpoint", { op: "restore", ref: "0" })).isError).toBe(true);
    expect((await h.callTool("checkpoint", { op: "restore", mode: "files" })).isError).toBe(true);
    const unknown = await h.callTool("checkpoint", {
      op: "restore",
      mode: "files",
      ref: "deadbeef",
    });
    expect(unknown.isError).toBe(true);
  });

  it("auto-snapshots on a successful write tool_result", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "b.txt"), "made by write tool\n");
    await h.emitToolResult({
      toolName: "write",
      toolCallId: "t1",
      input: { path: join(project, "b.txt") },
      content: [{ type: "text", text: "ok" }],
    });
    expect(shadowGit(shadow, project, ["rev-list", "--count", "HEAD"])).toBe("2");
    expect(shadowGit(shadow, project, ["log", "-1", "--format=%s"])).toBe(
      "checkpoint (tool:write)",
    );
  });

  it("skips auto-snapshot for failed or non-mutating tool results", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.emitToolResult({
      toolName: "write",
      toolCallId: "t2",
      input: {},
      content: [{ type: "text", text: "boom" }],
      isError: true,
    });
    await h.emitToolResult({
      toolName: "read",
      toolCallId: "t3",
      input: {},
      content: [{ type: "text", text: "one" }],
    });
    expect(shadowGit(shadow, project, ["rev-list", "--count", "HEAD"])).toBe("1");
  });

  it("snapshots before a fork with the fork entry mapped", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "forked\n");
    await h.emit("session_before_fork", {
      type: "session_before_fork",
      entryId: "entry-7",
      position: "before",
    });
    expect(shadowGit(shadow, project, ["rev-list", "--count", "HEAD"])).toBe("2");
    expect(shadowGit(shadow, project, ["log", "-1", "--format=%s"])).toBe("checkpoint (fork)");
    const mapping = h.entries.filter((e) => e.customType === "jardopi.checkpoint").at(-1);
    expect((mapping?.data as { entryId?: string } | undefined)?.entryId).toBe("entry-7");
  });
});

function gitIn(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

/**
 * Build a project repo with `main` and a diverged `feature` branch. `feature`
 * adds feature.txt; `main` mutates base.txt AFTER the branch point — so a
 * three-dot diff (merge-base) must show only feature.txt, never base.txt.
 * Leaves the repo checked out on `feature`.
 */
function makeReviewRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "jardopi-review-repo-"));
  gitIn(repo, ["init", "-q", "-b", "main"]);
  gitIn(repo, ["config", "user.email", "test@jardopi"]);
  gitIn(repo, ["config", "user.name", "jardopi test"]);
  gitIn(repo, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, "base.txt"), "base\n");
  gitIn(repo, ["add", "-A"]);
  gitIn(repo, ["commit", "-q", "-m", "base"]);
  gitIn(repo, ["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(repo, "feature.txt"), "hello from feature\n");
  gitIn(repo, ["add", "-A"]);
  gitIn(repo, ["commit", "-q", "-m", "add feature"]);
  gitIn(repo, ["checkout", "-q", "main"]);
  writeFileSync(join(repo, "base.txt"), "main-side-change\n");
  gitIn(repo, ["add", "-A"]);
  gitIn(repo, ["commit", "-q", "-m", "change base on main"]);
  gitIn(repo, ["checkout", "-q", "feature"]);
  return repo;
}

describe("jardopi-checkpoint /review", () => {
  let repo: string;
  let h: Harness;

  function lastNote(): { message: string; level: string | undefined } {
    const note = h.notifications.at(-1);
    if (note === undefined) throw new Error("expected a notification");
    return note;
  }

  beforeEach(async () => {
    repo = makeReviewRepo();
    h = createHarness({ cwd: repo });
    await h.load(extension);
  });

  it("registers /review", () => {
    expect(h.commands.has("review")).toBe(true);
    expect(h.commands.has("diff")).toBe(false);
  });

  it("shows what compare adds via three-dot (merge-base) diff", async () => {
    await h.runCommand("review", "main against feature");
    const note = lastNote();
    expect(note.level).toBe("info");
    expect(note.message).toContain("review: main...feature");
    expect(note.message).toContain("feature.txt");
    expect(note.message).toContain("hello from feature");
    // Three-dot excludes the base-side change made on main after branching.
    expect(note.message).not.toContain("main-side-change");
  });

  it("is read-only — leaves branch, HEAD, and working tree untouched", async () => {
    const before = gitIn(repo, ["rev-parse", "HEAD"]);
    await h.runCommand("review", "main against feature");
    expect(gitIn(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature");
    expect(gitIn(repo, ["rev-parse", "HEAD"])).toBe(before);
    expect(gitIn(repo, ["status", "--porcelain"])).toBe("");
  });

  it("defaults compare to current branch and base to the repo default branch", async () => {
    await h.runCommand("review", "");
    const note = lastNote();
    expect(note.level).toBe("info");
    expect(note.message).toContain("review: main...feature");
    expect(note.message).toContain("feature.txt");
  });

  it("treats a lone argument as the base, defaulting compare to the current branch", async () => {
    await h.runCommand("review", "main");
    expect(lastNote().message).toContain("review: main...feature");
    expect(lastNote().message).toContain("feature.txt");
  });

  it("reports no differences when compare adds nothing over base", async () => {
    await h.runCommand("review", "feature against feature");
    const note = lastNote();
    expect(note.level).toBe("info");
    expect(note.message).toContain("no differences");
  });

  it("errors clearly on a nonexistent compare or base branch", async () => {
    await h.runCommand("review", "main against nope");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain("compare branch not found: nope");
    await h.runCommand("review", "nope against feature");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain("base branch not found: nope");
  });

  it("errors clearly outside a git repository", async () => {
    const nonRepo = mkdtempSync(join(tmpdir(), "jardopi-review-nonrepo-"));
    const h2 = createHarness({ cwd: nonRepo });
    await h2.load(extension);
    await h2.runCommand("review", "main against feature");
    const note = h2.notifications.at(-1);
    expect(note?.level).toBe("error");
    expect(note?.message).toContain("not a git repository");
  });
});

describe("parseReviewArgs", () => {
  it("returns both undefined for empty input", () => {
    expect(parseReviewArgs("")).toEqual({ base: undefined, compare: undefined });
    expect(parseReviewArgs("   ")).toEqual({ base: undefined, compare: undefined });
  });
  it("treats a lone token as the base", () => {
    expect(parseReviewArgs("main")).toEqual({ base: "main", compare: undefined });
  });
  it("splits `<base> against <compare>` and trims surrounding whitespace", () => {
    expect(parseReviewArgs("  main   against   feature ")).toEqual({
      base: "main",
      compare: "feature",
    });
  });
  it("matches `against` case-insensitively", () => {
    expect(parseReviewArgs("main AGAINST feature")).toEqual({ base: "main", compare: "feature" });
  });
  it("handles a leading or trailing keyword", () => {
    expect(parseReviewArgs("against feature")).toEqual({ base: undefined, compare: "feature" });
    expect(parseReviewArgs("main against")).toEqual({ base: "main", compare: undefined });
  });
});

describe("truncateDiff", () => {
  it("passes short diffs through unchanged", () => {
    const diff = "line1\nline2\nline3";
    expect(truncateDiff(diff, "main", "feature")).toBe(diff);
  });
  it("caps long diffs and appends a note pointing at the full command", () => {
    const diff = Array.from({ length: 450 }, (_, i) => `line ${i}`).join("\n");
    const out = truncateDiff(diff, "main", "feature");
    const lines = out.split("\n");
    expect(lines).toHaveLength(401);
    expect(lines[400]).toContain("more line(s) truncated");
    expect(lines[400]).toContain("git diff main...feature");
    expect(out).not.toContain("line 449");
  });
});
