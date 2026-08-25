// npm `prepare` script: arm the versioned hooks in scripts/git-hooks on every
// dependency install. Plain node with no imports beyond the standard library,
// because `prepare` also runs for installs that omit devDependencies.
import { execFileSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const HOOKS_PATH = "scripts/git-hooks";
const HOOKS = ["pre-commit", "commit-msg"];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const yes = process.argv.includes("--yes");
const ci = process.env.CI !== undefined && process.env.CI !== "" && process.env.CI !== "false";

const git = (...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

async function confirm(question) {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question(question);
    return answer.trim().toLowerCase() === "y";
  } finally {
    readline.close();
  }
}

let current;
try {
  git("rev-parse", "--git-dir");
  try {
    current = git("config", "--local", "--get", "core.hooksPath");
  } catch {
    current = "";
  }
} catch {
  // Not a git checkout: installed as a dependency or from a tarball. Nothing to arm.
  process.exit(0);
}

if (current !== HOOKS_PATH) {
  const from = current === "" ? "unset" : current;
  if (current !== "") {
    console.warn(`git-hooks: core.hooksPath is ${from}, not ${HOOKS_PATH}`);
    const proceed =
      ci ||
      yes ||
      (process.stdin.isTTY && (await confirm(`git-hooks: switch to ${HOOKS_PATH}? [y/N] `)));
    if (!proceed) {
      console.log("git-hooks: leaving core.hooksPath unchanged");
      process.exit(0);
    }
  }
  try {
    git("config", "--local", "core.hooksPath", HOOKS_PATH);
  } catch (error) {
    // Restore the previous setting before surfacing the write failure.
    try {
      if (current === "") git("config", "--local", "--unset", "core.hooksPath");
      else git("config", "--local", "core.hooksPath", current);
    } catch {
      // Best-effort restore; the write failure is what gets reported.
    }
    throw error;
  }
  console.log(`git-hooks: core.hooksPath ${HOOKS_PATH} (was ${from})`);
}

// A checkout that loses the exec bit (Windows, unzipped archive) leaves git
// silently skipping the hook rather than reporting it.
for (const hook of HOOKS) {
  const file = join(root, HOOKS_PATH, hook);
  const mode = statSync(file).mode;
  if ((mode & 0o111) !== 0o111) chmodSync(file, mode | 0o755);
}
