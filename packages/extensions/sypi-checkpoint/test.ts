import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { SelectListTheme } from "@synthryn/sypi-tui";
import { projectDir } from "../../core/paths.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";
import type { BranchBoardResult } from "./board.ts";
import { branchCountLine, buildBranchRows, createBranchBoard } from "./board.ts";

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

describe("sypi-checkpoint", () => {
  let h: Harness;
  let project: string;
  let shadow: string;

  beforeEach(async () => {
    project = mkdtempSync(join(tmpdir(), "sypi-checkpoint-proj-"));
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
    expect(shadow.startsWith(join(h.home, "checkpoints"))).toBe(true);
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

  it("honors checkpoint.listLimit from the active profile", async () => {
    writeProfile({ name: "personal", checkpoint: { listLimit: 1 } });
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });

    const result = await h.callTool("checkpoint", { op: "list" });
    expect((result.content[0]?.text ?? "").split("\n")).toHaveLength(1);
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

  it("restore mode:conversation reports its mapping without rewinding conversation state", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    h.entries.push({
      type: "custom",
      customType: "sypi.checkpoint",
      data: { commit: first, trigger: "manual", entryId: "entry-42" },
    });
    h.entries.push({ type: "custom", customType: "sypi.later", data: "later conversation" });
    const beforeRestore = structuredClone(h.entries);
    const result = await h.callTool("checkpoint", {
      op: "restore",
      mode: "conversation",
      ref: first,
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("entry-42");
    expect(result.content[0]?.text).toContain("files: not rewound");
    expect(result.content[0]?.text).toContain("not rewound");
    expect(h.entries).toEqual(beforeRestore);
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

  it("restore defaults to files and conversation reporting", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    h.entries.push({
      type: "custom",
      customType: "sypi.checkpoint",
      data: { commit: first, trigger: "manual", entryId: "entry-42" },
    });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });

    const result = await h.callTool("checkpoint", { op: "restore", ref: first });
    expect(result.isError).not.toBe(true);
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
    expect(result.content[0]?.text).toContain("files: restored");
    expect(result.content[0]?.text).toContain("conversation:");
  });

  it("restore defaults its mode and rejects unknown refs", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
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
    expect(shadowGit(shadow, project, ["log", "-1", "--format=%s"])).toBe("checkpoint (write)");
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
    const mapping = h.entries.filter((e) => e.customType === "sypi.checkpoint").at(-1);
    expect((mapping?.data as { entryId?: string } | undefined)?.entryId).toBe("entry-7");
  });

  it("registers /undo", () => {
    expect(h.commands.has("undo")).toBe(true);
  });

  it("/undo reverts files to the pre-turn snapshot, honestly labeled files-only", async () => {
    // turn_start captures the pre-turn tree (a.txt = "one" from beforeEach).
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: 0 });
    // The turn edits the file and auto-snapshots the change.
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.emitToolResult({
      toolName: "write",
      toolCallId: "t1",
      input: { path: join(project, "a.txt") },
      content: [{ type: "text", text: "ok" }],
    });
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("two\n");

    await h.runCommand("undo", "");
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
    expect(existsSync(join(project, ".git"))).toBe(false);
    const note = h.notifications.at(-1);
    expect(note?.level).toBe("info");
    expect(note?.message).toContain("pre-turn");
    expect(note?.message).toContain("conversation not rewound");
  });

  it("/undo reports there is nothing to revert before any turn has started", async () => {
    await h.runCommand("undo", "");
    const note = h.notifications.at(-1);
    expect(note?.level).toBe("info");
    expect(note?.message).toContain("no pre-turn snapshot");
  });

  it("a named label bookmarks a snapshot and is navigable by name on restore", async () => {
    const snap = await h.callTool("checkpoint", { op: "snapshot", label: "pristine" });
    expect(snap.isError).not.toBe(true);
    expect(snap.content[0]?.text).toContain("@pristine");
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });

    // Restore by the bookmark name — not an index or a commit id.
    const restored = await h.callTool("checkpoint", {
      op: "restore",
      mode: "files",
      ref: "pristine",
    });
    expect(restored.isError).not.toBe(true);
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
  });

  it("op:list shows the bookmark name next to the labeled checkpoint", async () => {
    await h.callTool("checkpoint", { op: "snapshot", label: "before-refactor" });
    const result = await h.callTool("checkpoint", { op: "list" });
    expect(result.content[0]?.text).toContain("@before-refactor");
  });

  it("rejects an invalid label without leaving a checkpoint behind", async () => {
    const bad = await h.callTool("checkpoint", { op: "snapshot", label: "two words" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]?.text).toContain("whitespace");
    const list = await h.callTool("checkpoint", { op: "list" });
    expect(list.content[0]?.text).toContain("no checkpoints yet");
  });

  it("auto-snapshots carry an op-derived intent label that reads as an action timeline", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.emitToolResult({
      toolName: "edit",
      toolCallId: "e1",
      input: { path: join(project, "a.txt"), op: "str_replace" },
      content: [{ type: "text", text: "ok" }],
    });
    const list = await h.callTool("checkpoint", { op: "list" });
    const lines = (list.content[0]?.text ?? "").split("\n");
    expect(lines[0]).toContain("checkpoint (edit str_replace)");
    expect(lines[1]).toContain("checkpoint (manual)");
  });

  it("refuses to snapshot a workspace root containing nested git repositories", async () => {
    // A committed nested repo, so `git add -A` reaches the embedded-repo
    // warning path rather than failing outright on an unborn HEAD.
    const nested = join(project, "nested-repo");
    execFileSync("git", ["init", "-q", nested]);
    execFileSync("git", ["-C", nested, "config", "user.email", "test@sypi"]);
    execFileSync("git", ["-C", nested, "config", "user.name", "sypi test"]);
    writeFileSync(join(nested, "f.txt"), "hi\n");
    execFileSync("git", ["-C", nested, "add", "-A"]);
    execFileSync("git", ["-C", nested, "commit", "-q", "-m", "init"]);

    const result = await h.callTool("checkpoint", { op: "snapshot" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "checkpoint: cannot snapshot - this directory contains nested git repositories " +
        "(a workspace root, not a single repo) - start sypi inside an individual repo " +
        "to enable checkpoints",
    );
    // No partial snapshot: the shadow repo never gets a commit out of this
    // (rev-parse on an unborn HEAD exits nonzero, so a throw itself proves it).
    expect(() => shadowGit(shadow, project, ["rev-parse", "--verify", "--quiet", "HEAD"])).toThrow(
      /Command failed/,
    );
  });

  it("parent-of-repos checkpoint fails loudly with a non-empty cause, never an empty message", async () => {
    // Incident repro: session cwd is the PARENT of a git repo and the
    // edits live INSIDE the nested repo. This used to return
    // `shadow commit failed:` with an EMPTY message, leaving no rollback.
    const nested = join(project, "Acme-Native-Members");
    execFileSync("git", ["init", "-q", nested]);
    execFileSync("git", ["-C", nested, "config", "user.email", "test@sypi"]);
    execFileSync("git", ["-C", nested, "config", "user.name", "sypi test"]);
    writeFileSync(join(nested, "app.ts"), "export const x = 1\n");
    execFileSync("git", ["-C", nested, "add", "-A"]);
    execFileSync("git", ["-C", nested, "commit", "-q", "-m", "init"]);
    // An uncommitted edit inside the nested repo, as the incident had.
    writeFileSync(join(nested, "app.ts"), "export const x = 2 // TODO keep me\n");

    const result = await h.callTool("checkpoint", { op: "snapshot" });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? "";
    // The core of the fix: the failure message is never blank.
    expect(text.trim()).not.toBe("");
    expect(text).not.toMatch(/^shadow commit failed:\s*$/);
    // Fails loudly with the nested-repo diagnostic as the cause.
    expect(text).toContain("nested git repositories");
  });

  it("restore_file reverts a file to its last checkpoint content, read-only", async () => {
    writeFileSync(join(project, "a.txt"), "good\n");
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "bad edit\n");
    const result = await h.callTool("checkpoint", { op: "restore_file", file: "a.txt" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toBe("restored a.txt from checkpoint");
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("good\n");
    // Read-only: no .git ever appears in the project working tree.
    expect(existsSync(join(project, ".git"))).toBe(false);
  });

  it("restore_file falls back to git HEAD when no checkpoint holds the file, mutating nothing", async () => {
    const repo = mkdtempSync(join(tmpdir(), "sypi-checkpoint-headrepo-"));
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["-C", repo, "config", "user.email", "test@sypi"]);
    execFileSync("git", ["-C", repo, "config", "user.name", "sypi test"]);
    writeFileSync(join(repo, "c.txt"), "committed\n");
    execFileSync("git", ["-C", repo, "add", "-A"]);
    execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);
    const headBefore = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();

    const h2 = createHarness({ cwd: repo });
    await h2.load(extension);
    writeFileSync(join(repo, "c.txt"), "dirty\n");
    const result = await h2.callTool("checkpoint", { op: "restore_file", file: "c.txt" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toBe("restored c.txt from HEAD");
    expect(readFileSync(join(repo, "c.txt"), "utf8")).toBe("committed\n");
    // No mutating git: HEAD unmoved and the tree matches HEAD again (clean).
    expect(
      execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    ).toBe(headBefore);
    expect(execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" })).toBe(
      "",
    );
  });

  it("restore_file resolves a file inside a nested repo from a parent-of-repos cwd", async () => {
    // The recovery path for the exact incident layout: cwd is the parent, the
    // file lives in a nested repo, and only read-only git is used.
    const nested = join(project, "Acme-Native-Members");
    execFileSync("git", ["init", "-q", nested]);
    execFileSync("git", ["-C", nested, "config", "user.email", "test@sypi"]);
    execFileSync("git", ["-C", nested, "config", "user.name", "sypi test"]);
    writeFileSync(join(nested, "app.ts"), "export const x = 1 // TODO keep me\n");
    execFileSync("git", ["-C", nested, "add", "-A"]);
    execFileSync("git", ["-C", nested, "commit", "-q", "-m", "init"]);
    writeFileSync(join(nested, "app.ts"), "export const x = 2\n");

    const result = await h.callTool("checkpoint", {
      op: "restore_file",
      file: join("Acme-Native-Members", "app.ts"),
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("from HEAD");
    expect(readFileSync(join(nested, "app.ts"), "utf8")).toBe(
      "export const x = 1 // TODO keep me\n",
    );
  });

  it("restore_file requires a file and warns clearly when it is in neither checkpoint nor HEAD", async () => {
    expect((await h.callTool("checkpoint", { op: "restore_file" })).isError).toBe(true);
    const missing = await h.callTool("checkpoint", { op: "restore_file", file: "nope.txt" });
    expect(missing.isError).toBe(true);
    expect(missing.content[0]?.text).toContain("cannot restore nope.txt");
  });
});

function gitIn(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

/**
 * A project repo with `main` and a diverged `feature` branch; `main` mutates
 * base.txt after the branch point, so a three-dot diff must show only
 * feature.txt. Leaves the repo checked out on `feature`.
 */
function makeReviewRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "sypi-review-repo-"));
  gitIn(repo, ["init", "-q", "-b", "main"]);
  gitIn(repo, ["config", "user.email", "test@sypi"]);
  gitIn(repo, ["config", "user.name", "sypi test"]);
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

describe("sypi-checkpoint /review", () => {
  let repo: string;
  let h: Harness;

  function lastNote(): { message: string; level: string | undefined } {
    const note = h.notifications.at(-1);
    if (note === undefined) throw new Error("expected a notification");
    return note;
  }

  /** The last diff handed to the model: string content, sent invisibly + turn-triggering. */
  function lastReview(): string {
    const sent = h.sentMessages.at(-1) as
      | { content: unknown; display?: boolean; options?: { triggerTurn?: boolean } }
      | undefined;
    if (sent === undefined) throw new Error("expected a review message sent to the model");
    expect(sent.display).toBe(false);
    expect(sent.options?.triggerTurn).toBe(true);
    if (typeof sent.content !== "string") throw new Error("expected string review content");
    return sent.content;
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

  it("feeds the three-dot (merge-base) diff to the model, never the transcript", async () => {
    await h.runCommand("review", "main against feature");
    const review = lastReview();
    expect(review).toContain("feature.txt");
    expect(review).toContain("hello from feature");
    // Three-dot excludes the base-side change made on main after branching.
    expect(review).not.toContain("main-side-change");
    // The user-visible notification is a status line — never the raw diff.
    const note = lastNote();
    expect(note.level).toBe("info");
    expect(note.message).toContain("reviewing main...feature");
    expect(note.message).not.toContain("feature.txt");
    expect(note.message).not.toContain("hello from feature");
  });

  it("is read-only — leaves branch, HEAD, and working tree untouched", async () => {
    const before = gitIn(repo, ["rev-parse", "HEAD"]);
    await h.runCommand("review", "main against feature");
    expect(gitIn(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feature");
    expect(gitIn(repo, ["rev-parse", "HEAD"])).toBe(before);
    expect(gitIn(repo, ["status", "--porcelain"])).toBe("");
  });

  it("opens the branch picker on a bare invocation and reviews the picked branch", async () => {
    h.queueCustom("feature");
    await h.runCommand("review", "");
    expect(lastReview()).toContain("feature.txt");
    expect(lastNote().message).toContain("reviewing main...feature");
  });

  it("cancels silently when the branch picker is dismissed", async () => {
    // No queued custom value → ctx.ui.custom resolves undefined, i.e. Esc.
    await h.runCommand("review", "");
    expect(h.sentMessages).toHaveLength(0);
    expect(h.notifications).toHaveLength(0);
  });

  it("an explicit target skips the picker even when a branch is queued", async () => {
    // Were the picker to open it would return "main"; the explicit arg must win.
    h.queueCustom("main");
    await h.runCommand("review", "main against feature");
    expect(lastReview()).toContain("feature.txt");
    expect(lastNote().message).toContain("reviewing main...feature");
  });

  it("without a UI, a bare invocation reviews the current branch vs the default base", async () => {
    h.hasUI = false;
    await h.runCommand("review", "");
    expect(lastReview()).toContain("feature.txt");
    expect(lastNote().message).toContain("reviewing main...feature");
  });

  it("treats a lone argument as the base, defaulting compare to the current branch", async () => {
    await h.runCommand("review", "main");
    expect(lastReview()).toContain("feature.txt");
    expect(lastNote().message).toContain("reviewing main...feature");
  });

  it("reports no differences when compare adds nothing over base", async () => {
    await h.runCommand("review", "feature against feature");
    const note = lastNote();
    expect(note.level).toBe("info");
    expect(note.message).toContain("no differences");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("errors clearly on a nonexistent compare or base branch", async () => {
    await h.runCommand("review", "main against nope");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain("compare branch not found: nope");
    await h.runCommand("review", "nope against feature");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain("base branch not found: nope");
  });

  it("hints at the against keyword when given two refs without it", async () => {
    await h.runCommand("review", "main feature");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain('need the "against" keyword');
    expect(lastNote().message).toContain("/review main against feature");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("errors clearly outside a git repository", async () => {
    const nonRepo = mkdtempSync(join(tmpdir(), "sypi-review-nonrepo-"));
    const h2 = createHarness({ cwd: nonRepo });
    await h2.load(extension);
    await h2.runCommand("review", "main against feature");
    const note = h2.notifications.at(-1);
    expect(note?.level).toBe("error");
    expect(note?.message).toContain("not a git repository");
  });

  function fakeAtlassianTool(): void {
    h.tools.set("atlassian", {
      name: "atlassian",
      description: "stub",
      parameters: {},
      execute: () => Promise.resolve({ content: [], details: undefined }),
    });
  }

  it("rejects a ticket param when Jira isn't connected", async () => {
    await h.runCommand("review", "main against feature ticket:PROJ-123");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain("run /atlassian to log in first");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("rejects a malformed ticket key even when Jira is connected", async () => {
    fakeAtlassianTool();
    await h.runCommand("review", "main against feature ticket:not-a-key");
    expect(lastNote().level).toBe("error");
    expect(lastNote().message).toContain("must look like a Jira key");
    expect(h.sentMessages).toHaveLength(0);
  });

  it("threads a valid ticket into the model-facing review request", async () => {
    fakeAtlassianTool();
    await h.runCommand("review", "main against feature ticket:proj-123");
    const review = lastReview();
    expect(review).toContain("addresses ticket PROJ-123");
    expect(review).toContain("feature.txt");
    expect(lastNote().message).toContain("reviewing main...feature");
  });

  it("accepts a bare ticket param and still resolves branches sensibly", async () => {
    fakeAtlassianTool();
    h.hasUI = false;
    await h.runCommand("review", "ticket:PROJ-123");
    expect(lastReview()).toContain("addresses ticket PROJ-123");
    expect(lastNote().message).toContain("reviewing main...feature");
  });
});

/** Identity theme — the board renders plain strings under test. */
const BRANCH_THEME: SelectListTheme = {
  selectedPrefix: (text) => text,
  selectedText: (text) => text,
  description: (text) => text,
  scrollInfo: (text) => text,
  noMatch: (text) => text,
};

describe("branch picker board", () => {
  const BRANCHES = ["feature", "feat-x", "main"];

  function mount(): {
    board: ReturnType<typeof createBranchBoard>;
    outcome: () => { called: boolean; value: BranchBoardResult };
  } {
    let called = false;
    let value: BranchBoardResult;
    const board = createBranchBoard(BRANCHES, "feature", BRANCH_THEME, (result) => {
      called = true;
      value = result;
    });
    return { board, outcome: () => ({ called, value }) };
  }

  it("builds rows valued by branch name and marks the current branch", () => {
    const rows = buildBranchRows(BRANCHES, "feature");
    expect(rows.map((row) => row.value)).toEqual(["feature", "feat-x", "main"]);
    expect(rows[0]?.label).toContain("(current)");
    expect(rows[2]?.label).toBe("main");
  });

  it("lists every branch and shows the branch count before typing", () => {
    const { board } = mount();
    const view = board.render(80).join("\n");
    expect(view).toContain(branchCountLine(BRANCHES.length));
    for (const branch of BRANCHES) expect(view).toContain(branch);
  });

  it("type-to-filter narrows the list by branch-name prefix", () => {
    const { board } = mount();
    board.handleInput("f");
    board.handleInput("e");
    board.handleInput("a");
    const view = board.render(80).join("\n");
    expect(view).toContain("filter: fea");
    expect(view).toContain("feature");
    expect(view).toContain("feat-x");
    expect(view).not.toContain("main");
  });

  it("Backspace trims the filter query back toward the full list", () => {
    const { board } = mount();
    board.handleInput("m");
    expect(board.render(80).join("\n")).not.toContain("feature");
    board.handleInput("\x7f");
    const view = board.render(80).join("\n");
    expect(view).toContain(branchCountLine(BRANCHES.length));
    expect(view).toContain("feature");
  });

  it("Enter reviews the highlighted (filtered) branch", () => {
    const { board, outcome } = mount();
    board.handleInput("m");
    board.handleInput("\r");
    expect(outcome()).toEqual({ called: true, value: "main" });
  });

  it("Esc dismisses with no selection", () => {
    const { board, outcome } = mount();
    board.handleInput("\x1b");
    expect(outcome()).toEqual({ called: true, value: undefined });
  });
});
