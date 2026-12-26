import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runTool } from "../src/git.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-git-programs-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("the read tools run no program that the repository's git settings name", async () => {
  const repo = join(root, "repo");
  const marker = join(root, "ran");
  const program = join(root, "program.sh");
  writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> '${marker}'\ncat >/dev/null\n`, {
    mode: 0o755,
  });
  execFileSync("git", ["init", "-q", repo]);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  writeFileSync(join(repo, ".gitattributes"), "* filter=evil diff=evil\n");
  writeFileSync(join(repo, "file"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  for (const key of [
    "core.fsmonitor",
    "core.pager",
    "diff.external",
    "diff.evil.textconv",
    "filter.evil.clean",
  ])
    git("config", key, program);
  writeFileSync(join(repo, "file"), "two\n");

  for (const tool of ["git.status", "git.diff", "git.log", "git.show"])
    await runTool(repo, tool, {});

  expect(existsSync(marker)).toBe(false);
});
