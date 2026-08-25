import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectDiff, readProjectFile } from "./src/files.ts";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("remote file handoff", () => {
  it("rejects an oversized file before returning content", () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-remote-files-"));
    temporaryRoots.push(root);
    writeFileSync(join(root, "large.txt"), Buffer.alloc(1_048_577, 0x61));

    expect(() => readProjectFile(root, "large.txt")).toThrow(
      "file exceeds the 1 MiB mobile editor limit",
    );
  });

  it("returns the diff for a tracked file that changed", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-remote-diff-"));
    temporaryRoots.push(root);
    const file = join(root, "tracked.txt");
    writeFileSync(file, "before\n");
    execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["add", "--", "tracked.txt"], { cwd: root, stdio: "ignore" });
    writeFileSync(file, "after\n");

    await expect(projectDiff(root)).resolves.toContain("-before\n+after\n");
  });

  it("returns an empty diff for a project that is not a git checkout", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-remote-diff-"));
    temporaryRoots.push(root);
    await expect(projectDiff(root)).resolves.toBe("");
  });
});
