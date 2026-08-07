import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectAutoPromptEntries,
  collectAutoThemeEntries,
  collectResourceFiles,
} from "../src/core/package-resources.ts";

describe("package-resources ignore file failures", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      // Some fixtures lock down a subpath; restore before recursive removal.
      chmodSync(root, 0o755);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails closed and reports an unreadable .gitignore instead of scanning excluded files", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-package-resources-"));
    roots.push(dir);
    writeFileSync(join(dir, "secret.md"), "should have been excluded");
    const gitignore = join(dir, ".gitignore");
    writeFileSync(gitignore, "secret.md\n");
    chmodSync(gitignore, 0o000);

    const warnings: string[] = [];
    const files = collectAutoPromptEntries(dir, (message) => warnings.push(message));

    // Fail closed: with the ignore file unreadable, nothing in this directory
    // is trusted to have been correctly filtered, so nothing is returned.
    expect(files).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(gitignore);

    chmodSync(gitignore, 0o644);
  });

  it("keeps scanning normally when a readable .gitignore excludes files", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-package-resources-"));
    roots.push(dir);
    writeFileSync(join(dir, "keep.md"), "kept");
    writeFileSync(join(dir, "secret.md"), "excluded");
    writeFileSync(join(dir, ".gitignore"), "secret.md\n");

    const warnings: string[] = [];
    const files = collectAutoPromptEntries(dir, (message) => warnings.push(message));

    expect(files).toEqual([join(dir, "keep.md")]);
    expect(warnings).toEqual([]);
  });

  it("fails closed on an unreadable theme directory ignore file", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-package-resources-theme-"));
    roots.push(dir);
    writeFileSync(join(dir, "theme.json"), "{}");
    const gitignore = join(dir, ".gitignore");
    writeFileSync(gitignore, "theme.json\n");
    chmodSync(gitignore, 0o000);

    const warnings: string[] = [];
    const files = collectAutoThemeEntries(dir, (message) => warnings.push(message));

    expect(files).toEqual([]);
    expect(warnings).toHaveLength(1);

    chmodSync(gitignore, 0o644);
  });

  it("fails closed on an unreadable ignore file nested under a resource directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-package-resources-nested-"));
    roots.push(dir);
    const nested = join(dir, "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "excluded.json"), "{}");
    writeFileSync(join(dir, "top.json"), "{}");
    const nestedIgnore = join(nested, ".gitignore");
    writeFileSync(nestedIgnore, "excluded.json\n");
    chmodSync(nestedIgnore, 0o000);

    const warnings: string[] = [];
    const files = collectResourceFiles(dir, "themes", (message) => warnings.push(message));

    // The sibling top-level file is still collected; only the nested
    // directory whose ignore file couldn't be verified is excluded whole.
    expect(files).toEqual([join(dir, "top.json")]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(nestedIgnore);

    chmodSync(nestedIgnore, 0o644);
  });

  it("fails closed and reports a directory that cannot be read, distinct from an empty one", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-package-resources-unreadable-"));
    roots.push(dir);
    const locked = join(dir, "locked");
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, "hidden.md"), "unreachable");
    chmodSync(locked, 0o000);

    try {
      const warnings: string[] = [];
      const files = collectAutoPromptEntries(locked, (message) => warnings.push(message));

      // An unreadable directory must not resolve to the same empty result as
      // one that genuinely holds nothing: the caller could not look, and the
      // warning says so.
      expect(files).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(locked);
      expect(warnings[0]).toContain("could not read directory");
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it("fails closed and reports a nested unreadable directory while still collecting its readable sibling", () => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-package-resources-nested-unreadable-"));
    roots.push(dir);
    writeFileSync(join(dir, "top.json"), "{}");
    const locked = join(dir, "locked");
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, "hidden.json"), "{}");
    chmodSync(locked, 0o000);

    try {
      const warnings: string[] = [];
      const files = collectResourceFiles(dir, "themes", (message) => warnings.push(message));

      expect(files).toEqual([join(dir, "top.json")]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(locked);
      expect(warnings[0]).toContain("could not read directory");
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});
