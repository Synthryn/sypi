import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getGitInstallPath, installGit } from "../src/core/package-install-git.ts";
import type { PackageInstallHost } from "../src/core/package-install-context.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { GitSource } from "../src/utils/git.ts";

const PACKAGE_DIRECTORY = "packages/extensions/optional/sypi-ast-edit";

function runGit(cwd: string, args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function createRepository(root: string): string {
  const repository = join(root, "repository");
  mkdirSync(repository, { recursive: true });
  runGit(repository, ["init", "--initial-branch=trunk"]);
  runGit(repository, ["config", "user.email", "test@example.com"]);
  runGit(repository, ["config", "user.name", "Test"]);

  const packageDirectory = join(repository, PACKAGE_DIRECTORY);
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(join(packageDirectory, "index.ts"), 'export const branch = "trunk";\n');
  runGit(repository, ["add", PACKAGE_DIRECTORY]);
  runGit(repository, ["commit", "-m", "trunk extension"]);

  runGit(repository, ["switch", "-c", "main"]);
  writeFileSync(join(packageDirectory, "index.ts"), 'export const branch = "main";\n');
  runGit(repository, ["commit", "-am", "main extension"]);
  runGit(repository, ["switch", "trunk"]);
  return repository;
}

function runCommand(
  command: string,
  args: string[],
  options?: { cwd?: string; env?: Record<string, string> },
): string {
  const result = spawnSync(command, args, {
    cwd: options?.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      ...options?.env,
    },
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function createHost(cwd: string, agentDir: string): PackageInstallHost {
  const settingsManager = SettingsManager.inMemory();

  return {
    cwd,
    agentDir,
    settingsManager,
    npmFallbackResolver: undefined,
    emitProgress: () => {},
    runCommand: async (command, args, options) => {
      if (command !== "npm") runCommand(command, args, options);
    },
    runCommandCapture: async (command, args, options) =>
      runCommand(command, args, { cwd: options?.cwd, env: options?.env }),
    installGit: async () => {
      throw new Error("unexpected recursive git install");
    },
    getLocalGitUpdateTarget: async () => {
      throw new Error("unexpected git update target lookup");
    },
  };
}

function createSource(repository: string, ref?: string): GitSource {
  return {
    type: "git",
    repo: repository,
    host: "example.invalid",
    path: "user/repo",
    ...(ref === undefined ? {} : { ref }),
    directory: PACKAGE_DIRECTORY,
    pinned: ref !== undefined,
  };
}

describe("git extension installation", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-git-install-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("uses the repository default branch when no ref is requested", async () => {
    const repository = createRepository(tempDir);
    const agentDir = join(tempDir, "agent");
    const host = createHost(tempDir, agentDir);

    await installGit(host, createSource(repository), "user");

    const targetDir = getGitInstallPath(host, createSource(repository), "user");
    expect(runGit(repository, ["symbolic-ref", "--short", "HEAD"])).toBe("trunk");
    expect(runGit(targetDir, ["branch", "--show-current"])).toBe("trunk");
    expect(readFileSync(join(targetDir, PACKAGE_DIRECTORY, "index.ts"), "utf8")).toContain(
      'branch = "trunk"',
    );
  });

  it("checks out a requested ref independently of the default branch", async () => {
    const repository = createRepository(tempDir);
    const agentDir = join(tempDir, "agent");
    const host = createHost(tempDir, agentDir);
    const source = createSource(repository, "main");

    await installGit(host, source, "user");

    const targetDir = getGitInstallPath(host, source, "user");
    expect(runGit(targetDir, ["branch", "--show-current"])).toBe("");
    expect(readFileSync(join(targetDir, PACKAGE_DIRECTORY, "index.ts"), "utf8")).toContain(
      'branch = "main"',
    );
  });

  it("reports an actionable error when a requested ref is unavailable", async () => {
    const repository = createRepository(tempDir);
    const agentDir = join(tempDir, "agent");
    const host = createHost(tempDir, agentDir);
    const source = createSource(repository, "missing-ref");

    await expect(installGit(host, source, "user")).rejects.toThrow(
      'unable to check out git ref "missing-ref"',
    );
    expect(existsSync(getGitInstallPath(host, source, "user"))).toBe(false);
  });
});
