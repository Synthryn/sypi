#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const started = performance.now();
// Checks stop 3 s before the default limit so cleanup always has time left; cleanup then
// gets whatever remains, because deleting the snapshot slows down sharply under load.
const deadline = started + 25_000;
const HOOK_LIMIT_MS = Math.min(Number(process.env["SYPI_PRE_COMMIT_LIMIT_MS"]) || 28_000, 28_000);
let snapshot;

function run(command, args, options = {}) {
  const timeout = Math.floor(deadline - performance.now());
  if (timeout <= 0) throw new Error("30-second hook budget exhausted");
  return spawnSync(command, args, {
    cwd: options.cwd,
    encoding: options.encoding ?? "utf8",
    input: options.input,
    maxBuffer: 1_000_000,
    timeout,
  });
}

function checked(result, label) {
  if (result.error || result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    throw new Error(`${label}: ${result.error?.message ?? `exit ${result.status}`}`);
  }
  return result;
}

try {
  const gitRoot = checked(
    run("git", ["rev-parse", "--show-toplevel"]),
    "cannot resolve repository",
  ).stdout.trim();
  const staged = checked(
    run("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMRT", "-z"], { cwd: gitRoot }),
    "cannot inspect staged paths",
  )
    .stdout.split("\0")
    .filter(Boolean);

  const privateGuides = staged.filter((path) => /(^|\/)(AGENTS|CLAUDE)\.md$/u.test(path));
  if (privateGuides.length > 0) {
    throw new Error(`local agent guides cannot be committed: ${privateGuides.join(", ")}`);
  }
  if (staged.length === 0) process.exit(0);

  const commonDir = checked(
    run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: gitRoot }),
    "cannot resolve shared dependency root",
  ).stdout.trim();
  const candidates = [join(gitRoot, "node_modules"), join(dirname(commonDir), "node_modules")];
  const modules = candidates.find((dir) => {
    try {
      accessSync(join(dir, "oxlint", "bin", "oxlint"), constants.R_OK);
      accessSync(join(dir, "oxfmt", "bin", "oxfmt"), constants.R_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (!modules) throw new Error("oxlint and oxfmt are required; install dependencies explicitly");

  snapshot = mkdtempSync(join(tmpdir(), "sypi-pre-commit-"));
  checked(
    run("git", ["checkout-index", "--all", `--prefix=${snapshot}/`], { cwd: gitRoot }),
    "cannot create staged snapshot",
  );
  symlinkSync(
    modules,
    join(snapshot, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );

  const lintPaths = staged.filter((path) => /\.(?:[cm]?[jt]sx?|mts|cts)$/u.test(path));
  if (lintPaths.length > 0) {
    checked(
      run(
        process.execPath,
        [
          join(modules, "oxlint", "bin", "oxlint"),
          "--deny-warnings",
          "--no-error-on-unmatched-pattern",
          ...lintPaths,
        ],
        {
          cwd: snapshot,
        },
      ),
      "staged lint failed",
    );
  }

  // PLAN.md is force-tracked and byte-preserved despite its existing ignore rule.
  const formatPaths = staged.filter(
    (path) =>
      path !== "PLAN.md" &&
      /\.(?:[cm]?[jt]sx?|mts|cts|jsonc?|mdx?|ya?ml|css|scss|less|html|graphql|gql|vue|svelte)$/u.test(
        path,
      ),
  );
  if (formatPaths.length > 0) {
    checked(
      run(process.execPath, [join(modules, "oxfmt", "bin", "oxfmt"), "--check", ...formatPaths], {
        cwd: snapshot,
      }),
      "staged format check failed",
    );
  }

  checked(
    run("git", ["diff", "--cached", "--check", "--", ".", ":(exclude,glob)**/*.md"], {
      cwd: gitRoot,
    }),
    "staged whitespace check failed",
  );
} catch (error) {
  console.error(`pre-commit: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (snapshot) {
    const cleanup = spawnSync(
      process.execPath,
      [
        "-e",
        "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true })",
        snapshot,
      ],
      {
        encoding: "utf8",
        maxBuffer: 100_000,
        timeout: Math.max(1, Math.floor(started + HOOK_LIMIT_MS - performance.now())),
      },
    );
    if (cleanup.error || cleanup.status !== 0 || existsSync(snapshot)) {
      const reason = cleanup.error?.code ?? `exit ${cleanup.status}`;
      console.error(
        `pre-commit: could not delete the staged snapshot (${reason}); remove it with: rm -rf ${snapshot}`,
      );
      process.exitCode = 1;
    }
  }
}
