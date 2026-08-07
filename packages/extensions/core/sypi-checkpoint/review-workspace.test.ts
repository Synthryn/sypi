import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import extension from "./index.ts";
import {
  cleanupCheckpointHarnesses,
  createCheckpointHarness,
  type CheckpointHarness,
} from "./test-support.ts";

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function makeRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "sypi-review-workspace-"));
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "test@sypi"]);
  git(repo, ["config", "user.name", "sypi test"]);
  writeFileSync(join(repo, "base.txt"), "base\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  git(repo, ["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(repo, "feature.txt"), "feature\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "feature"]);
  return repo;
}

describe("checkpoint review workspace", () => {
  let h: CheckpointHarness;

  beforeEach(async () => {
    h = createCheckpointHarness(makeRepo());
    await h.load(extension);
  });

  afterEach(cleanupCheckpointHarnesses);

  it("uses the fullscreen branch workspace result as a read-only three-dot comparison", async () => {
    h.queueCustom({ destination: "main", source: "feature" });
    await h.runCommand("review", "");
    expect(h.boardFrames).toEqual([{ size: "fullscreen" }]);
    expect(h.sentMessages).toHaveLength(1);
    expect(h.notifications.at(-1)?.message).toContain("reviewing main...feature");
  });

  it("cancels the fullscreen branch workspace without a model request", async () => {
    await h.runCommand("review", "");
    expect(h.boardFrames).toEqual([{ size: "fullscreen" }]);
    expect(h.sentMessages).toHaveLength(0);
    expect(h.notifications).toHaveLength(0);
  });
});
