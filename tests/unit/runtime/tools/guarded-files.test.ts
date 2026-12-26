import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  isDeniedPath,
  setDeniedPaths,
} from "../../../../packages/runtime/src/tools/denied-paths.ts";
import { needsOwnConfirmation } from "../../../../packages/runtime/src/tools/managed-files/identity.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "guarded-"));
  mkdirSync(join(root, "private/deep"), { recursive: true });
  writeFileSync(join(root, "private/deep/token"), "made-up");
  writeFileSync(join(root, "plain.txt"), "x");
});
afterEach(() => {
  setDeniedPaths([], root);
  rmSync(root, { recursive: true, force: true });
});

it("asks on its own for writes under .git and the settings folder, and for a hard-linked file", () => {
  for (const path of [".git/hooks/pre-commit", ".GIT/config", ".sypi/settings.json"]) {
    expect(needsOwnConfirmation(join(root, path), "write"), path).toBe(true);
    expect(needsOwnConfirmation(join(root, path), "read"), path).toBe(false);
  }
  expect(needsOwnConfirmation(join(root, "plain.txt"), "write")).toBe(false);
  expect(needsOwnConfirmation(join(root, ".github/workflows/ci.yml"), "edit")).toBe(false);
  linkSync(join(root, "plain.txt"), join(root, "second-name.txt"));
  expect(needsOwnConfirmation(join(root, "second-name.txt"), "read")).toBe(true);
});

it("denies another hard-linked name of a file in a denied folder", () => {
  linkSync(join(root, "private/deep/token"), join(root, "innocent.txt"));
  setDeniedPaths(["private"], root);
  expect(isDeniedPath(join(root, "innocent.txt"))).toBe(true);
  expect(isDeniedPath(join(root, "plain.txt"))).toBe(false);
});

it("still denies through a symlink", () => {
  symlinkSync(join(root, "private"), join(root, "alias"));
  setDeniedPaths(["private"], root);
  expect(isDeniedPath(join(root, "alias/deep/token"))).toBe(true);
});
