// Explicit contributor command: arm the versioned hooks in scripts/git-hooks.
// Keep this out of npm lifecycle hooks, which can run during installs.
import { spawnSync } from "node:child_process";
import { chmodSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const HOOKS_PATH = "scripts/git-hooks";
const HOOKS = ["pre-commit", "commit-msg"];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const yes = process.argv.includes("--yes");

const git = (...args) =>
  spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  });

function must(result, what) {
  if (result.error || result.status !== 0) {
    throw new Error(
      `git-hooks: ${what} failed: ${result.error?.message ?? result.stderr.trim() ?? result.status}`,
    );
  }
  return result.stdout.replace(/\n$/u, "");
}

// `git config --get` exits 1 only for an absent key; any other failure is a real error.
// An explicitly empty value is a present setting, distinct from absence.
function readConfig(...scope) {
  const result = git("config", ...scope, "--get", "core.hooksPath");
  if (!result.error && result.status === 1) return undefined;
  return must(result, "reading core.hooksPath");
}

async function confirm(question) {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question(question);
    return answer.trim().toLowerCase() === "y";
  } finally {
    readline.close();
  }
}

const probe = git("rev-parse", "--git-dir");
if (probe.error?.code === "ENOENT" || /not a git repository/u.test(probe.stderr ?? "")) {
  // Not a git checkout: installed as a dependency or from a tarball. Nothing to arm.
  process.exit(0);
}
must(probe, "locating the git directory");

// The effective value includes inherited global/system config; the local value is
// kept separately so a failed write restores only local state.
const effective = readConfig();
const local = readConfig("--local");

if (effective !== HOOKS_PATH) {
  const from =
    effective === undefined ? "unset" : effective === "" ? "empty (hooks disabled)" : effective;
  if (effective !== undefined) {
    console.warn(`git-hooks: core.hooksPath is ${from}, not ${HOOKS_PATH}`);
    // CI or other environment presence is not consent: only --yes or a person at a terminal.
    const proceed =
      yes ||
      (process.stdin.isTTY === true &&
        (await confirm(`git-hooks: switch to ${HOOKS_PATH}? [y/N] `)));
    if (!proceed) {
      console.log("git-hooks: leaving core.hooksPath unchanged");
      process.exit(0);
    }
  }
  const write = git("config", "--local", "core.hooksPath", HOOKS_PATH);
  if (write.error || write.status !== 0) {
    // Restore only what the local scope held; never copy an inherited value into it.
    const restore =
      local === undefined
        ? git("config", "--local", "--unset-all", "core.hooksPath")
        : git("config", "--local", "core.hooksPath", local);
    if (restore.error || (restore.status !== 0 && !(local === undefined && restore.status === 5))) {
      console.error("git-hooks: could not restore the previous local core.hooksPath");
    }
    must(write, "writing core.hooksPath");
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
