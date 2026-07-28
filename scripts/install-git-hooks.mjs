// npm `prepare` script: arm the versioned hooks in scripts/git-hooks on every
// dependency install. Plain node with no imports beyond the standard library,
// because `prepare` also runs for installs that omit devDependencies.
import { execFileSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOOKS_PATH = "scripts/git-hooks";
const HOOKS = ["pre-commit", "commit-msg"];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const git = (...args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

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
  git("config", "--local", "core.hooksPath", HOOKS_PATH);
  const from = current === "" ? "unset" : current;
  console.log(`git-hooks: core.hooksPath ${HOOKS_PATH} (was ${from})`);
}

// A checkout that loses the exec bit (Windows, unzipped archive) leaves git
// silently skipping the hook rather than reporting it.
for (const hook of HOOKS) {
  const file = join(root, HOOKS_PATH, hook);
  const mode = statSync(file).mode;
  if ((mode & 0o111) !== 0o111) chmodSync(file, mode | 0o755);
}
