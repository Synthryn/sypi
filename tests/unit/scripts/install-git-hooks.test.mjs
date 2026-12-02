import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const INSTALLER = new URL("../../../scripts/install-git-hooks.mjs", import.meta.url).pathname;
const HOOKS_PATH = "scripts/git-hooks";

// Real git in a temporary repo with a copied installer; HOME/global/system config are isolated so
// nothing touches the owning checkout or the user's configuration. Hooks are never executed.
function fixture({ git = true, global, local } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sypi-hooks-"));
  const home = join(dir, "home");
  const globalConfig = join(dir, "global.gitconfig");
  mkdirSync(home);
  writeFileSync(globalConfig, "");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, HOOKS_PATH), { recursive: true });
  copyFileSync(INSTALLER, join(repo, "scripts", "install-git-hooks.mjs"));
  for (const hook of ["pre-commit", "commit-msg"]) {
    writeFileSync(join(repo, HOOKS_PATH, hook), "#!/bin/sh\nexit 1\n");
    chmodSync(join(repo, HOOKS_PATH, hook), 0o644);
  }
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const runGit = (cwd, ...args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    assert.equal(result.status === 0 || result.status === 1, true, result.stderr);
    return result;
  };
  if (git) runGit(repo, "init", "-q");
  if (global !== undefined)
    runGit(repo, "config", "--file", globalConfig, "core.hooksPath", global);
  if (local !== undefined) runGit(repo, "config", "--local", "core.hooksPath", local);
  const read = (...scope) => {
    const result = runGit(repo, "config", ...scope, "--get", "core.hooksPath");
    return result.status === 1 ? undefined : result.stdout.trim();
  };
  return {
    repo,
    env,
    globalConfig,
    read,
    modes: () =>
      ["pre-commit", "commit-msg"].map(
        (hook) => statSync(join(repo, HOOKS_PATH, hook)).mode & 0o777,
      ),
    install(args = [], extraEnv = {}) {
      return spawnSync(
        process.execPath,
        [join(repo, "scripts", "install-git-hooks.mjs"), ...args],
        {
          cwd: repo,
          env: { ...env, ...extraEnv },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 20_000,
        },
      );
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const notExecutable = [0o644, 0o644];

void test("unset hooks path installs locally and repairs the exec bit", () => {
  const f = fixture();
  try {
    const result = f.install();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.read("--local"), HOOKS_PATH);
    assert.deepEqual(f.modes(), [0o755, 0o755]);
  } finally {
    f.cleanup();
  }
});

void test("inherited global path is not replaced under CI without consent", () => {
  const f = fixture({ global: "/somewhere/else" });
  try {
    const result = f.install([], { CI: "true" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.read("--local"), undefined);
    assert.equal(f.read("--global"), "/somewhere/else");
    assert.deepEqual(f.modes(), notExecutable);
    assert.match(result.stdout, /unchanged/u);
  } finally {
    f.cleanup();
  }
});

void test("--yes replaces an inherited path only in the local scope", () => {
  const f = fixture({ global: "/somewhere/else" });
  try {
    const result = f.install(["--yes"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.read("--local"), HOOKS_PATH);
    assert.equal(f.read("--global"), "/somewhere/else");
    assert.deepEqual(f.modes(), [0o755, 0o755]);
  } finally {
    f.cleanup();
  }
});

void test("a different or explicitly empty local setting survives without consent", () => {
  for (const local of [".husky", ""]) {
    const f = fixture({ local });
    try {
      const result = f.install([], { CI: "1" });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(f.read("--local"), local);
      assert.deepEqual(f.modes(), notExecutable);
    } finally {
      f.cleanup();
    }
  }
});

void test("--yes replaces an explicitly empty local setting", () => {
  const f = fixture({ local: "" });
  try {
    assert.equal(f.install(["--yes"]).status, 0);
    assert.equal(f.read("--local"), HOOKS_PATH);
  } finally {
    f.cleanup();
  }
});

void test("an already selected path is idempotent without writing or prompting", () => {
  const local = fixture({ local: HOOKS_PATH });
  const inherited = fixture({ global: HOOKS_PATH });
  try {
    for (const f of [local, inherited]) {
      const result = f.install([], { CI: "true" });
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /was |not scripts/u);
      assert.deepEqual(f.modes(), [0o755, 0o755]);
    }
    assert.equal(local.read("--local"), HOOKS_PATH);
    assert.equal(inherited.read("--local"), undefined);
  } finally {
    local.cleanup();
    inherited.cleanup();
  }
});

void test("a genuine config read failure stops without touching hooks", () => {
  const f = fixture();
  try {
    writeFileSync(f.globalConfig, "[core\nbroken");
    const result = f.install(["--yes"]);
    assert.notEqual(result.status, 0);
    assert.deepEqual(f.modes(), notExecutable);
  } finally {
    f.cleanup();
  }
});

void test("a failed local write leaves inherited config out of local scope", () => {
  const f = fixture({ global: "/somewhere/else" });
  try {
    // A read-only git directory blocks the config lock file, so the write fails after consent.
    chmodSync(join(f.repo, ".git"), 0o555);
    const result = f.install(["--yes"]);
    chmodSync(join(f.repo, ".git"), 0o755);
    if (process.getuid?.() === 0) return; // root ignores file modes
    assert.notEqual(result.status, 0);
    assert.equal(f.read("--local"), undefined);
    assert.equal(f.read("--global"), "/somewhere/else");
  } finally {
    f.cleanup();
  }
});

void test("outside a git checkout the installer does nothing", () => {
  const f = fixture({ git: false });
  try {
    const result = f.install(["--yes"]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.modes(), notExecutable);
  } finally {
    f.cleanup();
  }
});
