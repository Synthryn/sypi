#!/usr/bin/env node
// Parallel runner for the emitted native test files (*.native-test.js).
//
// Each file runs in its own `node --test` process with a private HOME/TMPDIR under a short
// per-run root, so the temporary state, runtime sockets and sqlite files that a file creates
// never collide with another worker. Test semantics are unchanged: one process per file,
// --test-concurrency=1 inside it, the same emitted code CI's native lane runs.
//
//   node scripts/native-sweep.mjs [--jobs N] [--timeout SECONDS] [--no-prepare] [--list]
//                                 [--keep-going|--bail] [--log-dir DIR] [FILTER...]
//
// FILTER is a substring of the source path (e.g. `escape-stop` or `apps/tui/src/app/`).
// Exit status is 0 only when every selected file passes with at least one test.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { cpus, platform } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, ".cache", "ci-native");
const SOURCE_ROOTS = ["apps", "tests/consumer", "packages"];
const TEST_PATTERN = /\.native-test\.(?:ts|tsx|mjs|js)$/u;
const DEFAULT_TIMEOUT_SECONDS = 900;
const PLUGIN_ARCHIVES = ["goal", "memory", "notifications", "plan", "subagents"];

function usage(message) {
  if (message) console.error(`native-sweep: ${message}`);
  console.error(
    "usage: native-sweep.mjs [--jobs N] [--timeout SECONDS] [--no-prepare] [--list] [--bail] [--log-dir DIR] [FILTER...]",
  );
  process.exit(2);
}

/** Performance cores minus two on Apple silicon; otherwise logical CPUs minus two. */
function defaultJobs() {
  if (platform() === "darwin") {
    const result = spawnSync("sysctl", ["-n", "hw.perflevel0.logicalcpu"], { encoding: "utf8" });
    const performance = Number.parseInt(result.stdout ?? "", 10);
    if (result.status === 0 && performance > 0) return Math.max(1, performance - 2);
  }
  return Math.max(1, cpus().length - 2);
}

function parseArgs(argv) {
  const options = {
    jobs: defaultJobs(),
    timeout: DEFAULT_TIMEOUT_SECONDS,
    prepare: true,
    list: false,
    bail: false,
    logDirectory: join(ROOT, ".cache", "native-sweep"),
    filters: [],
  };
  const positive = (name, raw) => {
    if (!/^[1-9]\d*$/u.test(raw ?? "")) usage(`${name} requires a positive integer`);
    return Number(raw);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--jobs" || arg === "-j") options.jobs = positive(arg, argv[++i]);
    else if (arg === "--timeout") options.timeout = positive(arg, argv[++i]);
    else if (arg === "--no-prepare") options.prepare = false;
    else if (arg === "--list") options.list = true;
    else if (arg === "--bail") options.bail = true;
    else if (arg === "--keep-going") options.bail = false;
    else if (arg === "--log-dir") {
      const value = argv[++i];
      if (!value) usage("--log-dir requires a directory");
      options.logDirectory = resolve(value);
    } else if (arg.startsWith("-")) usage(`unsupported option ${arg}`);
    else options.filters.push(arg.replace(/\.js$/u, "").replace(/\.native-test$/u, ""));
  }
  return options;
}

function run(command, args, label) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`native-sweep: ${label} failed with status ${result.status}`);
    process.exit(result.status ?? 1);
  }
}

/** Mirrors the CI native lane's emit: same tsconfig base, plus the consumer native tests. */
function prepare() {
  preparePlugins();
  mkdirSync(join(ROOT, ".cache"), { recursive: true });
  const root = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8"));
  writeFileSync(
    join(ROOT, ".cache", "ci-native.json"),
    JSON.stringify({
      extends: "../tsconfig.json",
      compilerOptions: {
        noEmit: false,
        noCheck: true,
        rewriteRelativeImportExtensions: true,
        rootDir: "..",
        outDir: "./ci-native",
      },
      include: [
        ...root.include,
        "plugins/notifications/**/*.ts",
        "plugins/notifications/**/*.tsx",
        "tests/consumer/*.ts",
        "tests/consumer/*.tsx",
      ].map((path) => `../${path}`),
    }),
  );
  rmSync(OUT, { recursive: true, force: true });
  run(
    process.execPath,
    [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", ".cache/ci-native.json"],
    "tsc",
  );

  const journal = join(OUT, "packages/runtime/src/storage/journal.js");
  const source = 'new URL("./journal-worker.ts", import.meta.url)';
  const emitted = 'new URL("./journal-worker.js", import.meta.url)';
  const output = readFileSync(journal, "utf8");
  if (output.split(source).length !== 2 || output.includes(emitted))
    throw new Error("unexpected emitted journal worker URL");
  writeFileSync(journal, output.replace(source, emitted));
  for (const file of [
    "catalog/packages.json",
    "plugins/notifications/sypi-plugin.json",
    ...fixtureAssets(join(ROOT, "tests/fixtures")),
  ]) {
    const target = join(OUT, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
}

/** Plain-JS fixtures that tests import by relative path; tsc does not emit them. */
function fixtureAssets(directory) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...fixtureAssets(path));
    else if (/\.(?:mjs|json|pem)$/u.test(entry.name) && !entry.name.endsWith(".d.mts"))
      found.push(relative(ROOT, path));
  }
  return found;
}

/**
 * Official plugin archives that package-install native tests read from plugins/<id>. Built the
 * same way CI's "prepare the ... local SDK and archive" steps do; skipped when already present.
 */
function preparePlugins() {
  const npmCli = process.env["npm_execpath"];
  const npm = (cwd, ...args) => {
    const [command, prefix] = npmCli ? [process.execPath, [npmCli]] : ["npm", []];
    const result = spawnSync(command, [...prefix, ...args], { cwd, stdio: "inherit" });
    if (result.status !== 0) {
      console.error(`native-sweep: npm ${args.join(" ")} failed in ${relative(ROOT, cwd)}`);
      process.exit(result.status ?? 1);
    }
  };
  for (const id of PLUGIN_ARCHIVES) {
    const cwd = join(ROOT, "plugins", id);
    if (existsSync(join(cwd, `sypi-${id}-0.1.0.tgz`))) continue;
    console.log(`native-sweep: building plugins/${id} archive`);
    npm(
      cwd,
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      "--prefer-offline",
    );
    npm(cwd, "run", "build");
    npm(cwd, "run", "pack");
  }
}

function walk(directory, found) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, found);
    else if (TEST_PATTERN.test(entry.name)) found.push(relative(ROOT, path));
  }
}

/** Source-relative paths of every native test file. */
function sourceTests() {
  const found = [];
  for (const base of SOURCE_ROOTS) {
    const directory = join(ROOT, base);
    if (existsSync(directory)) walk(directory, found);
  }
  return found.toSorted((a, b) => a.localeCompare(b));
}

/** Emitted path for TypeScript tests; plain-JS tests run in place (they locate `dist/` relative to themselves). */
function runnablePath(sourcePath) {
  if (/\.(?:ts|tsx)$/u.test(sourcePath))
    return join(OUT, sourcePath.replace(/\.(?:ts|tsx)$/u, ".js"));
  return join(ROOT, sourcePath);
}

/** Counts from node's TAP summary; null when the process died before printing it. */
function parseSummary(text) {
  const read = (key) => {
    const matches = [...text.matchAll(new RegExp(`^# ${key} (\\d+)$`, "gmu"))];
    return matches.length === 0 ? null : Number(matches.at(-1)[1]);
  };
  return {
    tests: read("tests"),
    pass: read("pass"),
    fail: read("fail"),
    cancelled: read("cancelled"),
    skipped: read("skipped"),
  };
}

function formatSeconds(milliseconds) {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.prepare && !options.list) prepare();

  let files = sourceTests();
  if (options.filters.length > 0)
    files = files.filter((file) => options.filters.some((filter) => file.includes(filter)));
  if (files.length === 0) usage("no native test files selected");
  if (options.list) {
    for (const file of files) console.log(file);
    return;
  }
  const missing = files.filter((file) => !existsSync(runnablePath(file)));
  if (missing.length > 0) usage(`not emitted (run without --no-prepare): ${missing.join(", ")}`);

  // Longest files first keeps the tail short; source size is a usable proxy for duration.
  const queue = files
    .map((file) => ({ file, size: statSync(join(ROOT, file)).size }))
    .toSorted((a, b) => b.size - a.size || a.file.localeCompare(b.file))
    .map((entry) => entry.file);

  // macOS rejects unix socket paths over ~104 bytes, so keep the root short and unresolved
  // symlink-free (`/tmp` is a symlink to `/private/tmp`; the private store rejects symlinks).
  const scratch = mkdtempSync(join(realpathSync(platform() === "win32" ? "." : "/tmp"), "sw-"));
  rmSync(options.logDirectory, { recursive: true, force: true });
  mkdirSync(options.logDirectory, { recursive: true });

  const started = Date.now();
  const results = [];
  const children = new Set();
  const state = { stopping: false };
  let next = 0;

  const stopAll = (signal) => {
    state.stopping = true;
    for (const child of children) {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // already gone
      }
    }
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stopAll("SIGTERM");
      rmSync(scratch, { recursive: true, force: true });
      process.exit(130);
    });
  }

  async function runFile(file, slot) {
    const workDirectory = join(scratch, String(slot));
    const homeDirectory = join(workDirectory, "h");
    mkdirSync(homeDirectory, { recursive: true });
    const env = { ...process.env, HOME: homeDirectory, TMPDIR: workDirectory };
    delete env.NO_COLOR;
    delete env.FORCE_COLOR;
    const logPath = join(options.logDirectory, `${file.replace(/[\\/]/gu, "__")}.log`);
    const begin = Date.now();
    const child = spawn(
      process.execPath,
      ["--test", "--test-reporter=tap", "--test-concurrency=1", runnablePath(file)],
      { cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    children.add(child);
    let text = "";
    let timedOut = false;
    const collect = (chunk) => {
      text += chunk;
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }, options.timeout * 1000);
    const [code, signal] = await once(child, "close");
    clearTimeout(timer);
    children.delete(child);
    // Reap anything the file leaked (helper processes in its process group).
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // group already empty
    }
    rmSync(workDirectory, { recursive: true, force: true });
    const summary = parseSummary(text);
    let status = "pass";
    if (timedOut) status = "timeout";
    else if (signal || code !== 0 || (summary.fail ?? 0) > 0 || (summary.cancelled ?? 0) > 0)
      status = "fail";
    else if (!summary.pass) status = "fail"; // no tests ran: never a pass
    writeFileSync(logPath, text);
    return { file, status, summary, code, signal, duration: Date.now() - begin, logPath };
  }

  async function worker(slot) {
    while (!state.stopping && next < queue.length) {
      const file = queue[next++];
      const result = await runFile(file, slot);
      results.push(result);
      const counts = result.summary.pass === null ? "" : ` (${result.summary.pass} pass)`;
      console.log(
        `${result.status.toUpperCase().padEnd(7)} ${formatSeconds(result.duration).padStart(8)}  ${file}${counts}  [${results.length}/${queue.length}]`,
      );
      if (result.status !== "pass" && options.bail) stopAll("SIGTERM");
    }
  }

  console.log(
    `native-sweep: ${queue.length} files, ${Math.min(options.jobs, queue.length)} workers, ${options.timeout}s per-file timeout`,
  );
  await Promise.all(
    Array.from({ length: Math.min(options.jobs, queue.length) }, (_, i) => worker(i)),
  );
  rmSync(scratch, { recursive: true, force: true });

  const wall = Date.now() - started;
  const failed = results.filter((result) => result.status !== "pass");
  const total = (key) => results.reduce((sum, result) => sum + (result.summary[key] ?? 0), 0);
  console.log("\nSlowest files:");
  for (const result of results.toSorted((a, b) => b.duration - a.duration).slice(0, 10))
    console.log(`  ${formatSeconds(result.duration).padStart(8)}  ${result.file}`);
  if (failed.length > 0) {
    console.log("\nFailed files:");
    for (const result of failed) {
      const detail =
        result.status === "timeout"
          ? `timeout after ${options.timeout}s`
          : `exit ${result.signal ?? result.code}, fail ${result.summary.fail ?? "?"}`;
      console.log(
        `  ${result.status.padEnd(7)} ${result.file}  (${detail})\n          ${relative(ROOT, result.logPath)}`,
      );
    }
  }
  console.log(
    `\nnative-sweep: ${results.length - failed.length}/${queue.length} files passed; ${total("pass")} tests passed, ${total("fail")} failed, ${total("skipped")} skipped; wall ${formatSeconds(wall)} (sum of files ${formatSeconds(results.reduce((sum, r) => sum + r.duration, 0))})`,
  );
  process.exit(failed.length > 0 || results.length < queue.length ? 1 : 0);
}

await main();
