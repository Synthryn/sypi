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
const EXTENSION_TEST_FILE =
  /(?:\/test|\.(?:test|spec))\.(?:c|m)?js$|(?:\/test|\.(?:test|spec))\.tsx?$/u;

const LOCAL_COMMANDS = {
  oxlint: join(ROOT, "node_modules", "oxlint", "bin", "oxlint"),
  oxfmt: join(ROOT, "node_modules", "oxfmt", "bin", "oxfmt"),
  vitest: join(ROOT, "node_modules", "vitest", "vitest.mjs"),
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

function isSyTuiPath(path) {
  return (
    path === "packages/sytui" ||
    path.startsWith("packages/sytui/") ||
    path.startsWith("packages/sytui-") ||
    path.startsWith("scripts/sytui/") ||
    path.startsWith("test/sytui-") ||
    path.startsWith("benchmarks/sytui/") ||
    path.startsWith("examples/sytui-") ||
    path.startsWith("spec/sytui/") ||
    path === "tsconfig.sytui.json" ||
    path.startsWith(".github/workflows/sytui-")
  );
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
  if (path === "test/natives-smoke.test.ts") {
    return {
      key: "native",
      command: "vitest",
      args: ["run", "--config", "vitest.natives.config.ts", path],
    };
  }
  if (path === "test/edit-benchmark.test.ts") {
    return {
      key: "benchmark",
      command: "vitest",
      args: ["run", "--config", "vitest.benchmark.config.ts", path],
    };
  }
  if (!path.startsWith("packages/") && !path.startsWith("benchmarks/") && TEST_FILE.test(path)) {
    return { key: "root", command: "vitest", args: ["run", "--config", "vitest.config.ts", path] };
  }

  if (path.startsWith("packages/extensions/") && EXTENSION_TEST_FILE.test(path)) {
    return {
      key: "extensions",
      command: "vitest",
      args: ["run", "--config", "vitest.optional-packages.config.ts", path],
    };
  }
  const packageMatch =
    /^(packages\/(?:ai|coding-agent|agent|tui|storage\/sqlite-node))\/(.+)$/u.exec(path);
  if (packageMatch === null || !TEST_FILE.test(path)) return undefined;
  const packagePath = packageMatch[1];
  const packageRelative = packageMatch[2];
  if (packagePath === undefined || packageRelative === undefined) return undefined;
  if (packagePath === "packages/tui") {
    if (packageRelative.startsWith("test/vitest/")) {
      return {
        key: "packages/tui:vitest",
        command: "vitest",
        cwd: packagePath,
        args: ["run", packageRelative],
      };
    }
    return {
      key: "packages/tui:node",
      command: "node",
      cwd: packagePath,
      args: [
        "--test",
        "--test-reporter=dot",
        "--test-reporter-destination=stdout",
        packageRelative,
      ],
    };
  }
  const config =
    packagePath === "packages/storage/sqlite-node" ? "../../../vitest.base.ts" : undefined;
  return {
    key: packagePath,
    command: "vitest",
    cwd: packagePath,
    args: ["run", ...(config === undefined ? [] : ["--config", config]), packageRelative],
  };
}

const options = parseArguments(process.argv.slice(2));
const paths = [...new Set(changedPaths(options).map(normalizePath))]
  .filter((path) => !isSyTuiPath(path))
  .filter((path) => existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isFile())
  .toSorted((left, right) => left.localeCompare(right));

if (paths.length === 0) {
  console.log("check:fast: no non-SyTUI changed files");
  process.exit(0);
}

const lintPaths = paths.filter((path) => SOURCE_EXTENSIONS.test(path));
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
      if (pathArgument !== undefined) existing.args.push(pathArgument);
    }
  }
}

for (const { command, cwd, args } of tests.values()) {
  console.log(`check:fast: running ${command} ${args.join(" ")}`);
  if (!run(command, args, cwd)) process.exit(1);
}

if (tests.size === 0) {
  console.log(
    "check:fast: no changed test files; run the relevant package suite for behavior coverage",
  );
}
