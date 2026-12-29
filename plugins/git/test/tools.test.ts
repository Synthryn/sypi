import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configure } from "../src/config.ts";
import { GitError, runTool } from "../src/git.ts";
import { makeRepo, sh, write, type TestRepo } from "../../../tests/helpers/git-repo.ts";

let repo: TestRepo;
beforeEach(() => {
  repo = makeRepo();
});
afterEach(() => repo.remove());
const tool = (name: string, input: Record<string, unknown> = {}) => runTool(repo.root, name, input);

describe("read-only git tools on a real repository", () => {
  it("reports branch, modified, staged and untracked files", async () => {
    write(repo.root, "a.txt", "one\nTWO\nthree\n");
    write(repo.root, "src/b.txt", "alpha\nbeta\n");
    sh(repo.root, "add", "src/b.txt");
    write(repo.root, "new.txt", "x\n");
    const { text } = await tool("git.status");
    expect(text).toContain("## main");
    expect(text).toContain(" M a.txt");
    expect(text).toContain("M  src/b.txt");
    expect(text).toContain("?? new.txt");
  });

  it("diffs unstaged, staged, one path, a stat and a range", async () => {
    write(repo.root, "a.txt", "one\nTWO\nthree\n");
    write(repo.root, "src/b.txt", "alpha\nbeta\n");
    sh(repo.root, "add", "src/b.txt");
    expect((await tool("git.diff")).text).toMatch(/-two\n\+TWO/u);
    expect((await tool("git.diff")).text).not.toContain("beta");
    expect((await tool("git.diff", { staged: true })).text).toContain("+beta");
    expect((await tool("git.diff", { path: "a.txt" })).text).toContain("+TWO");
    expect((await tool("git.diff", { staged: true, stat: true })).text).toContain("src/b.txt");
    sh(repo.root, "commit", "-q", "-m", "fix: beta");
    expect((await tool("git.diff", { range: "HEAD~1..HEAD" })).text).toContain("+beta");
    expect((await tool("git.diff", { range: "HEAD~1..HEAD", path: "a.txt" })).text).toBe(
      "(no output)",
    );
  });

  it("lists commits with a count and a path filter, shows one commit, blames a range", async () => {
    write(repo.root, "a.txt", "one\nTWO\nthree\n");
    sh(repo.root, "commit", "-q", "-am", "fix: shout two");
    const all = (await tool("git.log")).text.trim().split("\n");
    expect(all).toHaveLength(2);
    expect(all[0]).toMatch(/^[0-9a-f]{7,}  \d{4}-\d{2}-\d{2}  Ada  fix: shout two$/u);
    expect((await tool("git.log", { n: 1 })).text.trim().split("\n")).toHaveLength(1);
    expect((await tool("git.log", { path: "src/b.txt" })).text).toBe(`${all[1]}\n`);
    const shown = (await tool("git.show", { rev: "HEAD" })).text;
    expect(shown).toContain("fix: shout two");
    expect(shown).toContain("+TWO");
    expect((await tool("git.show", { rev: "HEAD", path: "src/b.txt" })).text).not.toContain("+TWO");
    const blame = (await tool("git.blame", { path: "a.txt", startLine: 2, endLine: 2 })).text;
    expect(blame.trim().split("\n")).toHaveLength(1);
    expect(blame).toContain("TWO");
    expect(blame).toContain("Ada");
  });

  it("lists branches and names the current one, including a detached HEAD", async () => {
    sh(repo.root, "branch", "topic");
    const list = (await tool("git.branch", { mode: "list" })).text;
    expect(list).toContain("* main");
    expect(list).toContain("  topic");
    expect((await tool("git.branch", { mode: "current" })).text.trim()).toBe("main");
    sh(repo.root, "checkout", "-q", "--detach");
    expect((await tool("git.branch", { mode: "current" })).text).toMatch(
      /\(detached at [0-9a-f]+\)/u,
    );
  });

  it("refuses option injection, escaping paths and bad arguments before git runs", async () => {
    const out = join(repo.root, "pwned.txt");
    const refused = (name: string, input: Record<string, unknown>) =>
      expect(tool(name, input)).rejects.toBeInstanceOf(GitError);
    await refused("git.diff", { range: `--output=${out}` });
    await refused("git.diff", { range: "HEAD; touch x" });
    await refused("git.show", { rev: "-p" });
    await refused("git.diff", { path: "../outside" });
    await refused("git.log", { path: "/etc/passwd" });
    await refused("git.blame", { path: "a.txt\0b" });
    await refused("git.diff", { staged: true, range: "HEAD" });
    await refused("git.log", { n: 0 });
    await refused("git.log", { n: "5" });
    await refused("git.blame", { path: "a.txt", startLine: 5, endLine: 2 });
    await refused("git.branch", { mode: "delete" });
    await refused("git.status", { verbose: true });
    await refused("git.push", {});
    expect(existsSync(out)).toBe(false);
  });

  it("reports a missing path and a non-repository folder", async () => {
    await expect(tool("git.blame", { path: "missing.txt" })).rejects.toThrow(/no such path/u);
    await expect(runTool("/", "git.status", {})).rejects.toThrow(/not inside a git repository/u);
  });

  it("never runs programs named by repository config or an inherited GIT_ variable", async () => {
    // Git runs these through `sh`, which on Windows reads `\` as an escape.
    const root = repo.root.replaceAll("\\", "/");
    const marker = (name: string) => `${root}/ran-${name}`;
    const script = (name: string) => {
      const path = `${root}/${name}.sh`;
      writeFileSync(path, `#!/bin/sh\ntouch '${marker(name)}'\ncat\n`);
      chmodSync(path, 0o755);
      return path;
    };
    sh(repo.root, "config", "core.fsmonitor", script("fsmonitor"));
    sh(repo.root, "config", "diff.external", script("external"));
    sh(repo.root, "config", "diff.up.textconv", script("textconv"));
    write(repo.root, ".gitattributes", "*.txt diff=up\n");
    write(repo.root, "a.txt", "one\nTWO\nthree\n");
    process.env["GIT_EXTERNAL_DIFF"] = script("env-external");
    try {
      await tool("git.status");
      await tool("git.diff");
      await tool("git.show", { rev: "HEAD" });
      await tool("git.blame", { path: "a.txt" });
      expect(
        ["fsmonitor", "external", "textconv", "env-external"].map((n) => existsSync(marker(n))),
      ).toEqual([false, false, false, false]);
      // Control: plain git does run them, so the markers above prove the hardening.
      sh(repo.root, "status");
      sh(repo.root, "diff");
      expect(existsSync(marker("fsmonitor"))).toBe(true);
      expect(existsSync(marker("external"))).toBe(true);
    } finally {
      delete process.env["GIT_EXTERNAL_DIFF"];
    }
  });

  it("caps output to one host frame and says it was cut", async () => {
    write(repo.root, "big.txt", "line of text\n".repeat(60_000));
    sh(repo.root, "add", "big.txt");
    const { text, truncated } = await tool("git.diff", { staged: true });
    expect(truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify({ text, truncated }))).toBeLessThan(60_000);
    expect(text.startsWith("diff --git a/big.txt")).toBe(true);
  });
});

describe("git.ref", () => {
  it("reads committed files and folders of a named repository and nothing else", async () => {
    write(repo.root, "a.txt", "dirty working tree\n");
    configure({ references: `lib=${repo.root}` });
    try {
      expect((await tool("git.ref", { address: "@ref/lib/a.txt" })).text).toBe("one\ntwo\nthree\n");
      expect((await tool("git.ref", { address: "@ref/lib" })).text).toContain("a.txt");
      await expect(tool("git.ref", { address: "@ref/other/a.txt" })).rejects.toThrow(
        /No reference named other/u,
      );
      await expect(tool("git.ref", { address: "@ref/lib/../x" })).rejects.toThrow(GitError);
      await expect(tool("git.ref", { address: "@ref/lib/a.txt", rev: "--help" })).rejects.toThrow(
        GitError,
      );
    } finally {
      configure({});
    }
  });
});
