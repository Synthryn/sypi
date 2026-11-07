#!/usr/bin/env node
// Parallel runner for the emitted native test files (*.native-test.js).
//
// Each file runs in its own `node --test` process with a private HOME/TMPDIR (`/tmp/s<worker>`,
// kept short because runtime sockets must fit macOS's 103-byte path limit), so the temporary
// state, sockets and sqlite files that a file creates never collide with another worker. A file
// that fails under full parallelism is rerun once on fewer workers (--retries); passing only on
// retry is reported as flaky and fails the run unless --allow-flaky is given. Test semantics are unchanged: one process per file,
// --test-concurrency=1 inside it, the same emitted code CI's native lane runs.
//
//   node scripts/native-sweep.mjs [--jobs N] [--timeout SECONDS] [--retries N] [--retry-jobs N]
//                                 [--allow-flaky] [--no-prepare] [--list] [--bail] [--log-dir DIR] [FILTER...]
//
// FILTER is a substring of the source path (e.g. `escape-stop` or `apps/tui/src/app/`).
// Exit status is 0 only when every selected file passes with at least one test on its first attempt
// (or on a retry, with --allow-flaky).
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { cpus, platform } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// SYPI_NATIVE_SWEEP_ROOT lets scripts/native-sweep.test.mjs sweep a throwaway tree.
const ROOT =
  process.env["SYPI_NATIVE_SWEEP_ROOT"] ?? resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, ".cache", "ci-native");
const SOURCE_ROOTS = ["apps", "bench", "packages", "plugins/notifications", "tests/consumer"];
const TEST_PATTERN = /\.native-test\.(?:ts|tsx|mjs|js)$/u;
// Benchmark harnesses need caller-supplied environment (bench/README.md) and run only on request.
const HARNESSES = new Set(["bench/performance.native-test.ts"]);
const DEFAULT_TIMEOUT_SECONDS = 600;
const LINGER_MS = 15_000;
const MAX_SHARD_CASES = 6;
const HISTORY_CACHE = join(ROOT, ".cache", "native-sweep-history.json");
const HISTORY_SEED = join(ROOT, "scripts", "native-sweep-history.json");
const PLUGIN_ARCHIVES = ["goal", "memory", "notifications", "plan", "subagents"];

/** Remove a worker directory even when tests left read-only package trees behind. */
function removeTree(path) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EACCES")) throw error;
    spawnSync("chmod", ["-R", "u+w", path]);
    rmSync(path, { recursive: true, force: true });
  }
}

/** Signals a child's whole process group; a group that is already gone is not an error. */
function killGroup(child, signal) {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // already gone
  }
}

function usage(message) {
  if (message) console.error(`native-sweep: ${message}`);
  console.error(
    "usage: native-sweep.mjs [--jobs N] [--timeout SECONDS] [--retries N] [--retry-jobs N] [--shard-over SECONDS] [--allow-flaky] [--no-prepare] [--list] [--bail] [--log-dir DIR] [FILTER...]",
  );
  process.exit(2);
}

/**
 * Two fewer workers than performance cores on Apple silicon, otherwise one per logical CPU. A case is
 * CPU-bound (every frame commits on a native renderer) and the runtime, journal worker and helper
 * add to each worker's load, so a worker per performance core oversubscribes the machine: cases ran
 * 2-3x slower than alone (SYPI-504 sweep: 189 s against 50-90 s for the same case) and the
 * laptop throttled, which cost more than the two missing workers.
 */
function defaultJobs() {
  if (platform() === "darwin") {
    const result = spawnSync("sysctl", ["-n", "hw.perflevel0.logicalcpu"], { encoding: "utf8" });
    const performance = Number.parseInt(result.stdout ?? "", 10);
    if (result.status === 0 && performance > 0) return Math.max(2, performance - 2);
  }
  return Math.max(1, cpus().length);
}

function parseArgs(argv) {
  const options = {
    jobs: defaultJobs(),
    timeout: DEFAULT_TIMEOUT_SECONDS,
    prepare: true,
    retries: 1,
    retryJobs: 2,
    shardOver: 90,
    list: false,
    bail: false,
    allowFlaky: false,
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
    else if (arg === "--retries") {
      const raw = argv[++i];
      if (!/^\d+$/u.test(raw ?? "")) usage("--retries requires a non-negative integer");
      options.retries = Number(raw);
    } else if (arg === "--retry-jobs") options.retryJobs = positive(arg, argv[++i]);
    else if (arg === "--shard-over") options.shardOver = positive(arg, argv[++i]);
    else if (arg === "--allow-flaky") options.allowFlaky = true;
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

/** One sweep per machine at a time: workers share fixed scratch directories. */
function claimLock(lock) {
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return;
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  const holder = Number.parseInt(readFileSync(lock, "utf8"), 10);
  let alive = false;
  try {
    process.kill(holder, 0);
    alive = true;
  } catch {
    // stale lock
  }
  if (alive) usage(`another native sweep (pid ${holder}) is running; remove ${lock} if it is not`);
  writeFileSync(lock, String(process.pid));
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
    else if (TEST_PATTERN.test(entry.name) && !HARNESSES.has(relative(ROOT, path)))
      found.push(relative(ROOT, path));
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

/**
 * The file's own top-level cases with their durations. When a name pattern matches nothing, node
 * reports the file itself as the one passing "test"; that fallback is not a case.
 */
function parseCases(text, file) {
  const cases = [];
  for (const match of text.matchAll(
    /^(not )?ok \d+ - (.+)\n {2}---\n {2}duration_ms: ([\d.]+)/gmu,
  )) {
    const name = match[2];
    if (name.endsWith(emittedName(file)) || name === file) continue;
    cases.push({ name, failed: match[1] !== undefined, duration: Number(match[3]) });
  }
  return cases;
}

function emittedName(file) {
  return file.replace(/\.(?:ts|tsx)$/u, ".js");
}

function formatSeconds(milliseconds) {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Case timings from earlier runs: the user's cache first, then the checked-in seed. */
function loadHistory() {
  const history = new Map();
  for (const path of [HISTORY_SEED, HISTORY_CACHE]) {
    if (!existsSync(path)) continue;
    try {
      for (const [file, cases] of Object.entries(JSON.parse(readFileSync(path, "utf8")))) {
        const valid =
          Array.isArray(cases) &&
          cases.every(
            (entry) =>
              typeof entry?.name === "string" &&
              Number.isFinite(entry.duration) &&
              entry.duration >= 0,
          );
        if (valid) history.set(file, cases);
      }
    } catch {
      // A damaged history only costs scheduling quality.
    }
  }
  return history;
}

/**
 * Schedulable units. A file whose recorded cases add up to more than `shardOver` seconds is split
 * into shards of about that length; each shard runs exact case names, and one more shard skips
 * every recorded name and so runs whatever else the file has, which keeps the shards together
 * covering the whole file even after tests are added or renamed.
 */
function planUnits(files, history, shardOver) {
  const units = [];
  for (const file of files) {
    const cases = history.get(file) ?? [];
    const total = cases.reduce((sum, entry) => sum + entry.duration, 0) / 1000;
    if (cases.length < 2 || total <= shardOver) {
      const estimate = total > 0 ? total : statSync(join(ROOT, file)).size / 400;
      units.push({ file, label: "", pattern: null, estimate });
      continue;
    }
    // Never more shards than cases (an empty shard's empty pattern would run unrelated cases) and
    // never more than MAX_SHARD_CASES cases in one shard, however cheap their recorded timings.
    const count = Math.min(
      cases.length,
      Math.max(Math.ceil(total / shardOver), Math.ceil(cases.length / MAX_SHARD_CASES)),
    );
    const bins = Array.from({ length: count }, () => ({ names: [], load: 0 }));
    for (const entry of cases.toSorted((a, b) => b.duration - a.duration)) {
      const bin = bins
        .filter((candidate) => candidate.names.length < MAX_SHARD_CASES)
        .reduce((best, candidate) => (candidate.load < best.load ? candidate : best));
      bin.names.push(entry.name);
      bin.load += entry.duration;
    }
    const alternation = (names) => names.map(escapeRegExp).join("|");
    // Cases with no recorded timing cannot be enumerated or split, so the remainder shard is
    // budgeted as a typical recorded case rather than a token few seconds.
    const typical = cases.map((entry) => entry.duration / 1000).toSorted((a, b) => a - b)[
      Math.floor(cases.length / 2)
    ];
    bins.forEach((bin, index) =>
      units.push({
        file,
        label: `shard ${index + 1}/${count + 1}`,
        pattern: `^(?:${alternation(bin.names)})$`,
        estimate: bin.load / 1000,
      }),
    );
    units.push({
      file,
      label: `shard ${count + 1}/${count + 1} (other cases)`,
      // node:test runs a test whose parent (the file) matches a name pattern, so "everything else"
      // is expressed as a skip pattern over the known names rather than a negative lookahead.
      pattern: `^(?:${alternation(cases.map((entry) => entry.name))})$`,
      skip: true,
      estimate: Math.max(5, typical),
    });
  }
  return units.toSorted((a, b) => b.estimate - a.estimate || a.file.localeCompare(b.file));
}

const unitName = (unit) => (unit.label ? `${unit.file} [${unit.label}]` : unit.file);

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.prepare && !options.list) prepare();

  let files = sourceTests();
  if (options.filters.length > 0)
    files = files.filter((file) => options.filters.some((filter) => file.includes(filter)));
  if (files.length === 0) usage("no native test files selected");
  if (options.list) {
    const units = planUnits(files, loadHistory(), options.shardOver);
    for (const unit of units)
      console.log(`${unit.estimate.toFixed(0).padStart(5)}s  ${unitName(unit)}`);
    const sum = units.reduce((total, unit) => total + unit.estimate, 0);
    console.log(
      `${files.length} files, ${units.length} units, ~${sum.toFixed(0)}s of work, ~${(sum / options.jobs / 60).toFixed(1)} min on ${options.jobs} workers at recorded (loaded) timings`,
    );
    return;
  }
  const missing = files.filter((file) => !existsSync(runnablePath(file)));
  if (missing.length > 0) usage(`not emitted (run without --no-prepare): ${missing.join(", ")}`);

  const history = loadHistory();
  const queue = planUnits(files, history, options.shardOver);

  // macOS rejects unix socket paths over 103 bytes and some files budget nearly all of them, so
  // TMPDIR is as short as isolation allows: a fixed `/tmp/s<slot>` per worker (the symlink
  // resolved; the private store rejects symlinked ancestors). Tests create unique directories
  // below it, so sharing the root across runs is safe; the lock only stops two sweeps from
  // clearing each other's worker directories.
  const scratch = realpathSync(platform() === "win32" ? "." : "/tmp");
  const lock = join(scratch, "native-sweep.lock");
  claimLock(lock);
  rmSync(options.logDirectory, { recursive: true, force: true });
  mkdirSync(options.logDirectory, { recursive: true });

  const started = Date.now();
  const children = new Set();
  const state = { stopping: false };

  const stopAll = (signal) => {
    state.stopping = true;
    for (const child of children) killGroup(child, signal);
  };
  const cleanup = () => {
    for (let slot = 0; slot < options.jobs; slot++) removeTree(join(scratch, `s${slot}`));
    rmSync(lock, { force: true });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stopAll("SIGTERM");
      cleanup();
      process.exit(130);
    });
  }

  async function runUnit(unit, slot, suffix = "") {
    const workDirectory = join(scratch, `s${slot}`);
    const homeDirectory = join(workDirectory, "h");
    removeTree(workDirectory);
    mkdirSync(homeDirectory, { recursive: true });
    const env = { ...process.env, HOME: homeDirectory, TMPDIR: workDirectory };
    delete env.NO_COLOR;
    delete env.FORCE_COLOR;
    const stem = `${unit.file.replace(/[\\/]/gu, "__")}${unit.label ? `.shard-${unit.label.match(/\d+/u)[0]}` : ""}`;
    const logPath = join(options.logDirectory, `${stem}${suffix}.log`);
    const begin = Date.now();
    const child = spawn(
      process.execPath,
      [
        "--test",
        "--test-reporter=tap",
        "--test-concurrency=1",
        ...(unit.pattern === null
          ? []
          : [`${unit.skip ? "--test-skip-pattern" : "--test-name-pattern"}=${unit.pattern}`]),
        runnablePath(unit.file),
      ],
      { cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    children.add(child);
    let text = "";
    let timedOut = false;
    // node prints its summary last. A file whose leaked handles keep the process alive after the
    // summary has finished all its tests; reap it instead of idling until the unit timeout.
    // (--test-force-exit is not an option: it cancels the later tests of files that `await test()`.)
    let reaped = false;
    let lingering;
    const collect = (chunk) => {
      text += chunk;
      if (lingering === undefined && /^# duration_ms [\d.]+$/mu.test(text)) {
        lingering = setTimeout(() => {
          reaped = true;
          killGroup(child, "SIGKILL");
        }, LINGER_MS);
      }
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, "SIGKILL");
    }, options.timeout * 1000);
    const [code, signal] = await once(child, "close");
    clearTimeout(timer);
    clearTimeout(lingering);
    children.delete(child);
    // Reap anything the file leaked (helper processes in its process group).
    killGroup(child, "SIGKILL");
    removeTree(workDirectory);
    const summary = parseSummary(text);
    const cases = parseCases(text, unit.file);
    const ran = cases.length;
    let status = "pass";
    if (timedOut) status = "timeout";
    else if (
      (!reaped && (signal || code !== 0)) ||
      (summary.fail ?? 0) > 0 ||
      (summary.cancelled ?? 0) > 0
    )
      status = "fail";
    // A whole file that ran no case never passes; a shard may legitimately match none of its names.
    else if (unit.pattern === null && ran === 0) status = "fail";
    writeFileSync(logPath, text);
    return { unit, status, ran, cases, code, signal, duration: Date.now() - begin, logPath };
  }

  /** Runs `list` on `jobs` workers; the results arrive in completion order. */
  async function runPass(list, jobs, label, suffix = "") {
    const results = [];
    let next = 0;
    async function worker(slot) {
      while (!state.stopping && next < list.length) {
        const unit = list[next++];
        const result = await runUnit(unit, slot, suffix);
        results.push(result);
        console.log(
          `${result.status.toUpperCase().padEnd(7)} ${formatSeconds(result.duration).padStart(8)}  ${unitName(unit)} (${result.ran} cases)  [${label}${results.length}/${list.length}]`,
        );
        if (result.status !== "pass" && options.bail) stopAll("SIGTERM");
      }
    }
    const workers = Math.min(jobs, list.length);
    await Promise.all(Array.from({ length: workers }, (_, slot) => worker(slot)));
    return results;
  }

  const workers = Math.min(options.jobs, queue.length);
  console.log(
    `native-sweep: ${files.length} files in ${queue.length} units, ${workers} workers, ${options.timeout}s per-unit timeout`,
  );
  const results = await runPass(queue, options.jobs, "");
  const firstPassWall = Date.now() - started;
  // Most failures under full parallelism are test deadlines that load pushed past; a failure that
  // survives a quieter second pass is real. The first failure stays in the log and the table.
  const flaky = [];
  let failed = results.filter((result) => result.status !== "pass");
  for (
    let attempt = 1;
    attempt <= options.retries && failed.length > 0 && !state.stopping;
    attempt++
  ) {
    console.log(
      `\nnative-sweep: retry ${attempt}/${options.retries} of ${failed.length} failed units on ${Math.min(options.retryJobs, failed.length)} workers`,
    );
    const retried = await runPass(
      failed.map((result) => result.unit),
      options.retryJobs,
      "retry ",
      `.retry${attempt}`,
    );
    for (const second of retried) {
      const index = results.findIndex((result) => result.unit === second.unit);
      if (second.status === "pass") flaky.push(results[index]);
      results[index] =
        second.status === "pass" ? { ...second, firstFailure: results[index] } : second;
    }
    failed = results.filter((result) => result.status !== "pass");
  }
  cleanup();

  // Remember case timings for the next run's scheduling and sharding. A whole-file run replaces the
  // file's record; a shard updates only the cases it ran. Only passing units contribute (a failed
  // unit's durations are partial or deadline-distorted), and an interrupted run writes nothing.
  if (!state.stopping && results.length === queue.length) {
    const next = new Map(history);
    for (const result of results) {
      if (result.status !== "pass" || result.cases.length === 0) continue;
      const file = result.unit.file;
      const known = result.unit.pattern === null ? [] : (next.get(file) ?? []);
      const byName = new Map(known.map((entry) => [entry.name, entry]));
      for (const entry of result.cases)
        byName.set(entry.name, { name: entry.name, duration: entry.duration });
      next.set(file, [...byName.values()]);
    }
    // Write beside and rename so a crash mid-write cannot leave a truncated history.
    mkdirSync(dirname(HISTORY_CACHE), { recursive: true });
    const temporary = `${HISTORY_CACHE}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(next)));
    renameSync(temporary, HISTORY_CACHE);
  }

  const wall = Date.now() - started;
  const byFile = new Map();
  for (const result of results) {
    const entry = byFile.get(result.unit.file) ?? { ran: 0, ok: true };
    entry.ran += result.ran;
    entry.ok &&= result.status === "pass";
    byFile.set(result.unit.file, entry);
  }
  const passedFiles = [...byFile.values()].filter((entry) => entry.ok && entry.ran > 0).length;
  console.log("\nSlowest units:");
  for (const result of results.toSorted((a, b) => b.duration - a.duration).slice(0, 10))
    console.log(`  ${formatSeconds(result.duration).padStart(8)}  ${unitName(result.unit)}`);
  if (flaky.length > 0) {
    console.log("\nFlaky (failed under load, passed on retry):");
    for (const first of flaky)
      console.log(
        `  ${first.status.padEnd(7)} ${unitName(first.unit)}  (first log: ${relative(ROOT, first.logPath)})`,
      );
  }
  if (failed.length > 0) {
    console.log("\nFailed units:");
    for (const result of failed) {
      const detail =
        result.status === "timeout"
          ? `timeout after ${options.timeout}s`
          : `exit ${result.signal ?? result.code}`;
      console.log(
        `  ${result.status.padEnd(7)} ${unitName(result.unit)}  (${detail})\n          ${relative(ROOT, result.logPath)}`,
      );
    }
  }
  console.log(
    `\nnative-sweep: ${passedFiles}/${files.length} files passed (${flaky.length} units only on retry); ${results.reduce((sum, r) => sum + r.ran, 0)} cases run in the final attempts; wall ${formatSeconds(wall)}, first pass ${formatSeconds(firstPassWall)} (sum of final attempts ${formatSeconds(results.reduce((sum, r) => sum + r.duration, 0))})`,
  );
  const flakyFailure = flaky.length > 0 && !options.allowFlaky;
  if (flakyFailure)
    console.error(
      `native-sweep: ${flaky.length} units passed only on retry; failing the run (pass --allow-flaky to accept)`,
    );
  process.exit(failed.length > 0 || flakyFailure || results.length < queue.length ? 1 : 0);
}

await main();
