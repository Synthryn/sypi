import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import extension from "./index.ts";
import {
  cleanupCheckpointHarnesses,
  createCheckpointHarness,
  type CheckpointHarness,
} from "./test-support.ts";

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
  let h: CheckpointHarness;
  let project: string;
  let shadow: string;

  beforeEach(async () => {
    project = mkdtempSync(join(tmpdir(), "sypi-checkpoint-proj-"));
    writeFileSync(join(project, "a.txt"), "one\n");
    h = createCheckpointHarness(project);
    shadow = projectStateDir("checkpoints", project);
    await h.load(extension);
  });

  afterEach(cleanupCheckpointHarnesses);

  it("does not own the core review command", () => {
    expect(h.commands.has("review")).toBe(false);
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
    h.scopedSettings.set("checkpoint", { listLimit: 1 });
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

  it("restore mode:conversation rewinds to its mapped session entry", async () => {
    const first = commitOf(await h.callTool("checkpoint", { op: "snapshot" }));
    h.entries.push({
      type: "custom",
      customType: "sypi.checkpoint",
      data: { commit: first, trigger: "manual", entryId: "entry-42" },
    });
    h.entries.push({ type: "custom", customType: "sypi.later", data: "later conversation" });
    const result = await h.callTool("checkpoint", {
      op: "restore",
      mode: "conversation",
      ref: first,
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("entry-42");
    expect(result.content[0]?.text).toContain("files: not rewound");
    expect(result.content[0]?.text).toContain("rewound");
    expect(h.conversationRewinds).toEqual(["entry-42"]);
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

  it("restore defaults to files and conversation rewind", async () => {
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
    expect(result.content[0]?.text).toContain("conversation: rewound");
    expect(h.conversationRewinds).toEqual(["entry-42"]);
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

  it("registers the unified history command and /undo compatibility command", () => {
    expect(h.commands.has("undo")).toBe(true);
    expect(h.commands.has("history")).toBe(true);
  });

  it("/history files moves through checkpoint history in both directions", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "three\n");

    await h.runCommand("history", "files older");
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
    await h.runCommand("undo", "newer");
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("two\n");
    expect(existsSync(join(project, ".git"))).toBe(false);
    const note = h.notifications.at(-1);
    expect(note?.level).toBe("info");
    expect(note?.message).toContain("checkpoint");
    expect(note?.message).toContain("conversation not rewound");
  });

  it("/undo opens the shared history picker for a bare command", async () => {
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "two\n");
    await h.callTool("checkpoint", { op: "snapshot" });
    writeFileSync(join(project, "a.txt"), "three\n");
    h.queueCustom("1");

    await h.runCommand("undo", "");
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("one\n");
    expect(h.boardFrames).toHaveLength(1);
  });

  it("/undo reports there are no checkpoints to browse", async () => {
    await h.runCommand("undo", "");
    const note = h.notifications.at(-1);
    expect(note?.level).toBe("info");
    expect(note?.message).toContain("no checkpoints yet");
  });

  it("/history navigates to a selected session point", async () => {
    h.addUserMessage("u1", "first message");
    h.addUserMessage("u2", "second message", "u1");
    h.queueCustom({ action: "tree", entryId: "u1" });

    await h.runCommand("history", "tree");

    expect(h.navigationTargets).toEqual(["u1"]);
    expect(h.boardFrames[0]?.title).toBe("history");
    expect(h.boardFrames[0]?.legend?.[0]).toContain("fork");
    expect(h.boardFrames[0]?.narrowLegend).toEqual(["t go · f fork · esc"]);
  });

  it("bare /history opens the session board with inline actions", async () => {
    h.addUserMessage("u1", "first message");
    h.addUserMessage("u2", "second message", "u1");
    h.queueCustom({ action: "tree", entryId: "u1" });

    await h.runCommand("history");

    expect(h.boardFrames.map((frame) => frame.title)).toEqual(["history"]);
    expect(h.navigationTargets).toEqual(["u1"]);
  });

  it("presents session history as a flat prompt-first list", async () => {
    h.addUserMessage("u1", "starting point");
    h.addUserMessage("alt", "alternate direction", "u1");
    h.addUserMessage("u2", "current direction", "u1");

    await h.runCommand("history");

    const body = h.boardBodies[0]?.join("\n") ?? "";
    expect(body).toContain("current direction");
    expect(body).toContain("active · latest");
    expect(body).toContain("alternate direction");
    expect(body).toContain("alternate");
    const alternateRow = h.boardBodies[0]?.find((row) => row.includes("alternate direction"));
    expect(alternateRow?.startsWith("  alternate direction")).toBe(true);
  });

  it("/history forks from a selected user message", async () => {
    h.addUserMessage("u1", "first message");
    h.queueCustom({ action: "fork", entryId: "u1" });

    await h.runCommand("history", "fork");

    expect(h.forkTargets).toEqual(["u1"]);
    expect(h.editorTexts).toEqual(["first message"]);
    expect(h.notifications.at(-1)?.message).toContain("forked session");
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

    const h2 = createCheckpointHarness(repo);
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
