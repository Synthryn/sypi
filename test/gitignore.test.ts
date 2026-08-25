/**
 * Regression guard for the `node_modules` gitignore pattern (a858a97). A
 * trailing slash restricts the pattern to real directories, so a symlinked
 * `node_modules` is reported as untracked, even though shared worktree setups
 * use it, instead of being ignored. Commit 40bf5af shows the result,
 * an absolute host path baked into a symlink blob, permanent in history.
 * This exercises the real property against this repo's actual `.gitignore`
 * so it survives an equivalent rewrite of the pattern, not the text alone.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function checkIgnore(target: string, cwd: string): { ignored: boolean; stdout: string } {
  try {
    const stdout = execFileSync("git", ["check-ignore", "-v", target], { cwd, encoding: "utf8" });
    return { ignored: true, stdout };
  } catch (err) {
    const e = err as { status?: number; stdout?: string };
    if (e.status === 1) return { ignored: false, stdout: e.stdout ?? "" };
    throw err;
  }
}

describe("gitignore: symlinked node_modules", () => {
  let repo: string;
  let linkTarget: string;

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(linkTarget, { recursive: true, force: true });
  });

  it("is ignored by this repo's actual .gitignore, not just a real directory", () => {
    repo = mkdtempSync(join(tmpdir(), "sypi-gitignore-repo-"));
    linkTarget = mkdtempSync(join(tmpdir(), "sypi-gitignore-target-"));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    writeFileSync(join(repo, ".gitignore"), readFileSync(join(ROOT, ".gitignore")));
    symlinkSync(linkTarget, join(repo, "node_modules"));

    const result = checkIgnore("node_modules", repo);
    expect(
      result.ignored,
      "a symlinked node_modules must be ignored — a directory-only pattern " +
        "(trailing slash) lets it slip through and get committed",
    ).toBe(true);
  });
});
