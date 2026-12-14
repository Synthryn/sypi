import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const COMMON_DIR = execFileSync(
  "git",
  ["-C", ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"],
  {
    encoding: "utf8",
  },
).trim();
const NODE_MODULES = join(dirname(COMMON_DIR), "node_modules");
const COMMIT_MSG = join(ROOT, "scripts/git-hooks/commit-msg");
const PRE_COMMIT = join(ROOT, "scripts/git-hooks/pre-commit");

function runCommitMessage(message) {
  const dir = mkdtempSync(join(tmpdir(), "sypi-commit-msg-"));
  try {
    const file = join(dir, "MESSAGE");
    writeFileSync(file, message);
    return spawnSync(process.execPath, [COMMIT_MSG, file], { encoding: "utf8", timeout: 10_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function git(cwd, args) {
  execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
}

/** Drops // and /* *\/ comments outside strings so JSON.parse reads the lint config. */
function stripJsonComments(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      const start = i;
      for (i += 1; text[i] !== '"'; i += 1) if (text[i] === "\\") i += 1;
      out += text.slice(start, i + 1);
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += char;
    }
  }
  return out;
}

/** The repository files the lint config loads as JS plugins, top level and per override. */
function lintPluginFiles() {
  const config = JSON.parse(stripJsonComments(readFileSync(join(ROOT, ".oxlintrc.json"), "utf8")));
  return [config, ...(config.overrides ?? [])].flatMap((entry) => entry.jsPlugins ?? []);
}

function initHookRepo(dir) {
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);
  git(dir, ["config", "user.name", "Hook test"]);
  for (const config of [".gitignore", ".oxlintrc.json", ".oxfmtrc.json", ...lintPluginFiles()]) {
    mkdirSync(dirname(join(dir, config)), { recursive: true });
    copyFileSync(join(ROOT, config), join(dir, config));
  }
  writeFileSync(join(dir, "package.json"), '{\n  "type": "module"\n}\n');
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "index.mjs"), "export const value = 1;\n");
  writeFileSync(join(dir, "README.md"), "A Markdown hard break.  \nNext line.\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "base"]);
  symlinkSync(
    NODE_MODULES,
    join(dir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
}

function preCommit(cwd, env = process.env) {
  return spawnSync("sh", [PRE_COMMIT], { cwd, encoding: "utf8", env, timeout: 35_000 });
}

void test("commit-msg accepts Conventional Commit subjects and checks only the subject", () => {
  for (const subject of [
    "feat(tui): add the chat transcript",
    "fix: keep the draft",
    "refactor(runtime)!: move providers",
  ]) {
    const result = runCommitMessage(`${subject}\n\nBody may describe context.\n`);
    assert.equal(result.status, 0, `${subject}: ${result.stderr}`);
  }
});

void test("commit-msg accepts a 72-character subject", () => {
  const result = runCommitMessage(`feat: ${"x".repeat(66)}\n`);
  assert.equal(result.status, 0, result.stderr);
});

void test("commit-msg rejects missing, draft, empty, generated and overlong subjects", () => {
  const invalid = [
    "add a workspace",
    "SYPI-1: add a workspace",
    "feature: add a workspace",
    "feat: ",
    "feat(Bad Scope): add a workspace",
    "Merge branch 'main'",
    'Revert "fix something"',
    "fixup! feat: add a workspace",
    `feat: ${"x".repeat(67)}`,
  ];

  for (const subject of invalid) {
    const result = runCommitMessage(`${subject}\n`);
    assert.notEqual(result.status, 0, `accepted: ${subject}`);
  }
});

void test("pre-commit checks staged content without rewriting unstaged work", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-pre-commit-"));
  try {
    initHookRepo(dir);

    const file = join(dir, "src", "index.mjs");
    writeFileSync(file, "export const value = 2;\n");
    git(dir, ["add", "src/index.mjs"]);
    const unstaged = "export const value=  2\n";
    writeFileSync(file, unstaged);
    writeFileSync(join(dir, "README.md"), "A staged Markdown hard break.  \nNext line.\n");
    git(dir, ["add", "README.md"]);

    const result = preCommit(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(file, "utf8"), unstaged);

    writeFileSync(join(dir, "src", "bad.mjs"), "const unused = 1;\n");
    git(dir, ["add", "src/bad.mjs"]);
    const rejected = preCommit(dir);
    assert.notEqual(rejected.status, 0);
    assert.match(`${rejected.stdout}${rejected.stderr}`, /no-unused-vars/u);
    assert.equal(readFileSync(file, "utf8"), unstaged);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("pre-commit refuses local agent guides", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-private-guide-"));
  try {
    git(dir, ["init", "-q"]);
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "AGENTS.md"), "private instructions\n");
    writeFileSync(join(dir, "CLAUDE.md"), "private instructions\n");
    git(dir, ["add", "-f", "nested/AGENTS.md", "CLAUDE.md"]);

    const result = preCommit(dir);
    assert.notEqual(result.status, 0);
    assert.equal(readFileSync(join(dir, "nested", "AGENTS.md"), "utf8"), "private instructions\n");
    assert.equal(readFileSync(join(dir, "CLAUDE.md"), "utf8"), "private instructions\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function commitWithSlowCleanup(dir, stallMs, extraEnv = {}) {
  initHookRepo(dir);
  writeFileSync(join(dir, "src", "index.mjs"), "export const value = 2;\n");
  git(dir, ["add", "src/index.mjs"]);
  const preload = join(dir, "stall-cleanup.cjs");
  writeFileSync(
    preload,
    [
      'const fs = require("node:fs");',
      'const { basename, dirname } = require("node:path");',
      'const { tmpdir } = require("node:os");',
      "const remove = fs.rmSync;",
      "fs.rmSync = function (path, ...args) {",
      '  if (dirname(String(path)) === tmpdir() && basename(String(path)).startsWith("sypi-pre-commit-")) {',
      `    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${stallMs});`,
      "  }",
      "  return remove.call(fs, path, ...args);",
      "};",
    ].join("\n"),
  );
  const nodeOptions = [process.env.NODE_OPTIONS, `--require=${JSON.stringify(preload)}`]
    .filter(Boolean)
    .join(" ");
  return preCommit(dir, { ...process.env, NODE_OPTIONS: nodeOptions, ...extraEnv });
}

void test("pre-commit succeeds when deleting its snapshot takes several seconds", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-cleanup-slow-"));
  try {
    const result = commitWithSlowCleanup(dir, 4_000);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /could not delete the staged snapshot/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("pre-commit fails and names the leftover snapshot when deleting it outlasts the hook time limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-cleanup-timeout-"));
  let residual;
  try {
    const result = commitWithSlowCleanup(dir, 10_000, { SYPI_PRE_COMMIT_LIMIT_MS: "1000" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /could not delete the staged snapshot \(ETIMEDOUT\)/u);
    residual = result.stderr.match(/remove it with: rm -rf ([^\r\n]+)/u)?.[1];
    assert.ok(residual);
    assert.equal(existsSync(residual), true);
  } finally {
    if (residual) rmSync(residual, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
