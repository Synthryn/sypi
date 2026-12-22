import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseStatus,
  readWorkspace,
} from "../../../../../apps/sypi/src/features/home/workspace.ts";

const markers = [
  ["package.json", "Node"],
  ["Cargo.toml", "Rust"],
] as const;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "home-ws-"));
  roots.push(dir);
  return dir;
};

describe("workspace status", () => {
  it("reads the branch and counts changed files, untracked included", () => {
    expect(parseStatus("## main...origin/main [ahead 1]\n M a.ts\n?? b.ts\n")).toEqual({
      branch: "main",
      changed: 2,
    });
  });

  it("reads a branch with no commits and a detached head", () => {
    expect(parseStatus("## No commits yet on trunk\n")).toEqual({ branch: "trunk", changed: 0 });
    expect(parseStatus("## HEAD (no branch)\n")).toEqual({
      branch: "HEAD (no branch)",
      changed: 0,
    });
  });

  it("finds the project type outside git, and the branch and changes inside it", async () => {
    const plain = tempDir();
    writeFileSync(join(plain, "Cargo.toml"), "");
    expect(await readWorkspace(plain, markers)).toMatchObject({
      project: "Rust",
      branch: undefined,
    });
    const repo = tempDir();
    mkdirSync(join(repo, "src"));
    execFileSync("git", ["init", "-q", "-b", "trunk"], { cwd: repo });
    writeFileSync(join(repo, "package.json"), "{}");
    expect(await readWorkspace(repo, markers)).toEqual({
      branch: "trunk",
      changed: 1,
      project: "Node",
    });
  });
});
