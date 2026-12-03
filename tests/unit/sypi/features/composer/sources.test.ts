import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { localSources } from "../../../../../apps/sypi/src/features/composer/sources.ts";

describe("localSources added roots", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("lists a broad root's ordinary files but not SyPi's own state", async () => {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-sources-"));
    const workspace = join(root, "w");
    const broad = join(root, "broad");
    const state = join(broad, "state");
    mkdirSync(workspace);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "x.txt"), "secret\n");
    writeFileSync(join(broad, "ok.txt"), "fine\n");
    const paths = await localSources(() => [broad], state).paths(
      workspace,
      new AbortController().signal,
    );
    expect(paths).toContain(`${broad}/ok.txt`);
    expect(paths.filter((path) => path.startsWith(state))).toEqual([]);
  });

  it("follows the ignore file through git, and lists from disk without git when git is off", async () => {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-sources-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(root, "ignored.txt"), "x\n");
    writeFileSync(join(root, "kept.txt"), "y\n");
    const signal = new AbortController().signal;
    const withGit = await localSources(
      () => [],
      undefined,
      () => true,
    ).paths(root, signal);
    expect(withGit).toContain("kept.txt");
    expect(withGit).not.toContain("ignored.txt");
    const withoutGit = await localSources(
      () => [],
      undefined,
      () => false,
    ).paths(root, signal);
    expect(withoutGit).toContain("kept.txt");
    expect(withoutGit).toContain("ignored.txt");
  });
});
