#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: process.cwd(),
  encoding: "utf8",
}).trim();
const SOURCE_EXTENSIONS = /\.(?:c|m)?js$|\.jsx?$|\.tsx?$/u;
const FORMAT_EXTENSIONS = /\.(?:c|m)?js$|\.jsx?$|\.tsx?$|\.jsonc?$|\.md$|\.ya?ml$|\.toml$/u;
const TEST_FILE = /\.(?:test|spec)\.(?:c|m)?js$|\.(?:test|spec)\.tsx?$/u;
const TEST_ROOTS = [
  "test/",
  "packages/protocol/src/",
  "packages/runtime/src/",
  "apps/tui/src/",
  "tests/platform/",
  "bench/",
];

const LOCAL_COMMANDS = {
  oxlint: join(ROOT, "node_modules", "oxlint", "bin", "oxlint"),
  oxfmt: join(ROOT, "node_modules", "oxfmt", "bin", "oxfmt"),
};

function fail(message) {
  console.error(`check:fast: ${message}`);
  process.exit(2);
}

function gitPaths(args) {
  try {
    const output = execFileSync("git", [...args, "-z"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    return output.split("\0").filter((path) => path.length > 0);
  } catch (error) {
    fail(`could not read changed paths: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseArguments(args) {
  let staged = false;
  let base;
  const explicit = [];
  let afterSeparator = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (afterSeparator) {
      explicit.push(arg);
      continue;
    }
    if (arg === "--") {
      afterSeparator = true;
      continue;
    }
    if (arg === "--staged") {
      staged = true;
      continue;
    }
    if (arg === "--base") {
      base = args[index + 1];
      if (base === undefined || base.startsWith("-")) fail("--base needs a git revision");
      index += 1;
      continue;
    }
    fail(`unknown option ${arg}`);
  }
  if (staged && base !== undefined) fail("--staged cannot be combined with --base");
  return { staged, base, explicit };
}

function changedPaths(options) {
  if (options.explicit.length > 0) return options.explicit;
  if (options.base !== undefined) {
    return gitPaths(["diff", "--name-only", String(options.base) + "...HEAD"]);
  }
  if (options.staged) return gitPaths(["diff", "--cached", "--name-only"]);
  return [
    ...gitPaths(["diff", "--name-only"]),
    ...gitPaths(["diff", "--cached", "--name-only"]),
    ...gitPaths(["ls-files", "--others", "--exclude-standard"]),
  ];
}

function normalizePath(path) {
  const absolute = resolve(ROOT, path);
  const relativePath = relative(ROOT, absolute).split("\\").join("/");
  if (relativePath === "" || relativePath.startsWith("../") || relativePath === "..") {
    fail(`path is outside the repository: ${path}`);
  }
  return relativePath;
}

function run(command, args, cwd = ROOT) {
  const workingDirectory = resolve(ROOT, cwd);
  if (command === "node") {
    const result = spawnSync(process.execPath, args, { cwd: workingDirectory, stdio: "inherit" });
    return result.status === 0;
  }
  const localCommand = LOCAL_COMMANDS[command];
  if (localCommand !== undefined && existsSync(localCommand)) {
    const result = spawnSync(process.execPath, [localCommand, ...args], {
      cwd: workingDirectory,
      stdio: "inherit",
    });
    return result.status === 0;
  }
  const result = spawnSync(command, args, {
    cwd: workingDirectory,
    stdio: "inherit",
  });
  return result.status === 0;
}

function testCommand(path) {
  const testPath = TEST_FILE.test(path)
    ? path
    : TEST_ROOTS.some((root) => path.startsWith(root)) && /\.tsx?$/u.test(path)
      ? path.replace(/\.tsx?$/u, ".test.ts")
      : undefined;
  if (testPath === undefined || !TEST_FILE.test(testPath) || !existsSync(join(ROOT, testPath))) {
    return undefined;
  }
  if (!TEST_ROOTS.some((root) => testPath.startsWith(root))) return undefined;
  return {
    key: testPath.startsWith("test/") ? "root" : "foundation",
    command: "node",
    args: [join(ROOT, "scripts/test.mjs"), "--files", testPath],
  };
}

function isCoreLintPath(path) {
  return (
    !path.startsWith("scripts/git-hooks/") &&
    ["packages/", "apps/tui/src/", "bench/", "scripts/", "test/", "tests/helpers/"].some((root) =>
      path.startsWith(root),
    )
  );
}

const options = parseArguments(process.argv.slice(2));
const paths = [...new Set(changedPaths(options).map(normalizePath))]
  .filter((path) => existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isFile())
  .toSorted((left, right) => left.localeCompare(right));

if (paths.length === 0) {
  console.log("check:fast: no changed files");
  process.exit(0);
}

const lintPaths = paths.filter((path) => SOURCE_EXTENSIONS.test(path) && isCoreLintPath(path));
const formatPaths = paths.filter((path) => FORMAT_EXTENSIONS.test(path));
let passed = true;

if (lintPaths.length > 0) {
  console.log(`check:fast: linting ${lintPaths.length} changed file(s)`);
  passed = run("oxlint", ["--type-aware", "--deny-warnings", ...lintPaths]) && passed;
}
if (formatPaths.length > 0) {
  console.log(`check:fast: checking format for ${formatPaths.length} changed file(s)`);
  passed = run("oxfmt", ["--check", ...formatPaths]) && passed;
}
if (!passed) process.exit(1);

const tests = new Map();
for (const path of paths) {
  const command = testCommand(path);
  if (command !== undefined) {
    const existing = tests.get(command.key);
    if (existing === undefined) tests.set(command.key, command);
    else {
      const pathArgument = command.args.at(-1);
      if (pathArgument !== undefined && !existing.args.includes(pathArgument)) {
        existing.args.push("--files", pathArgument);
      }
    }
  }
}

for (const { command, cwd, args } of tests.values()) {
  args.push("--process-scope", "group", "--deadline-ms", "120000");
  const externalInputs = process.env["SYPI_TEST_EXTERNAL_INPUTS"];
  if (externalInputs !== undefined) args.push("--external-inputs", externalInputs);
  console.log(`check:fast: running ${command} ${args.join(" ")}`);
  if (!run(command, args, cwd)) process.exit(1);
}

if (tests.size === 0) {
  console.log(
    "check:fast: no changed test files; run the relevant package suite for behavior coverage",
  );
}
