import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectDiff } from "./src/files.ts";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("remote file handoff", () => {
  it("returns an empty diff for a project that is not a git checkout", async () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-remote-diff-"));
    temporaryRoots.push(root);
    await expect(projectDiff(root)).resolves.toBe("");
  });
});
