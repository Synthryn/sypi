import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { projectDir } from "../../core/index.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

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
