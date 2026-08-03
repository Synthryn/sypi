import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  digestStatePath,
  formatDigest,
  readDigestConfig,
  runSessionDigest,
  type DigestCommit,
} from "../src/core/digest.ts";

let root: string;
let agentDir: string;
let cwd: string;

function git(args: readonly string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-digest-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  execFileSync("git", ["init", "-q", "-b", "main", cwd]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  git(["commit", "--allow-empty", "-q", "-m", "root"]);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function options(notifications: string[]) {
  return {
    cwd,
    agentDir,
    projectTrusted: false,
    notify: (message: string): void => {
      notifications.push(message);
    },
    now: () => 123,
  };
}

describe("session digest", () => {
  it("uses a per-project state path under product state", () => {
    const path = digestStatePath(agentDir, cwd);
    expect(path).toMatch(/state\/digest\/project-[0-9a-f]{8}\/state\.json$/);
  });

  it("baselines silently, then summarizes new commits once", async () => {
    const notifications: string[] = [];
    await runSessionDigest(options(notifications));
    expect(notifications).toEqual([]);
    expect(existsSync(digestStatePath(agentDir, cwd))).toBe(true);

    git(["commit", "--allow-empty", "-q", "-m", "feat: one"]);
    git(["commit", "--allow-empty", "-q", "-m", "fix: two"]);
    await runSessionDigest(options(notifications));

    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toContain("2 commits since last session:");
    expect(notifications[0]).toContain("feat: one");
    expect(notifications[0]).toContain("fix: two");
    await runSessionDigest(options(notifications));
    expect(notifications).toHaveLength(1);
  });

  it("re-baselines without notification when stored history is gone", async () => {
    const notifications: string[] = [];
    await runSessionDigest(options(notifications));
    const state = digestStatePath(agentDir, cwd);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      state,
      '{"lastCommit":"0000000000000000000000000000000000000000","lastSeenAt":0}\n',
    );
    await runSessionDigest(options(notifications));
    expect(notifications).toEqual([]);
  });

  it("uses trusted effective profile digest settings", () => {
    expect(readDigestConfig({ cwd, agentDir, projectTrusted: false })).toEqual({
      gitTimeoutMs: 2_000,
      maxShown: 10,
      subjectMax: 72,
    });
  });

  it("formats capped output with exact overflow", () => {
    const commits: DigestCommit[] = [
      { hash: "1234567", subject: "long subject" },
      { hash: "7654321", subject: "two" },
    ];
    const message = formatDigest(commits, 3, { gitTimeoutMs: 1, maxShown: 1, subjectMax: 5 });
    expect(message).toContain("3 commits since last session:");
    expect(message).toContain("long…");
    expect(message).toContain("...and 2 more");
  });
});
