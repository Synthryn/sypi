#!/usr/bin/env node
// Local full unit run: every Vitest file under the source roots on one machine, no selection.
//
//   node scripts/test-unit.mjs [VITEST ARGS...]
//   node scripts/test-unit.mjs [--files SELECTION.json] --lane base|client|serial [--lane ...] [--shard I/N]
//   node scripts/test-unit.mjs --node [--list]
//
// `--node` runs every tracked `*.test.mjs` (node:test) file except the ones that need inputs only
// a prepared package job has; `--list` prints that selection without running it. CI runs both
// forms (the `unit` jobs), and keeps its literal selections through scripts/test.mjs for the
// qualification job. `--lane` runs only the named lanes of the full run, so CI can spread them
// over jobs that together still run every lane; `--shard I/N` further splits the base and client
// lanes by test file (the two-file serial lane always runs whole). `--files` narrows the picked lanes to the test
// files of an affected-only selection (scripts/unit-selection.mjs); a full selection changes
// nothing, and a lane none of the files belong to does not run. Two machine facts are handled here rather than
// left to the caller:
//  - private runtime sockets must fit the platform path limit (103 bytes on macOS), so TMPDIR is
//    the canonical short `/tmp` (on macOS `/private/tmp`), not the per-user `/var/folders/...`;
//  - the private state store rejects symlinked ancestors, so TMPDIR must already be canonical.
// Official catalog archives (`node scripts/catalog.mjs`) are an input of the optional-workflow
// tests; a missing one stops the run with the command that builds it.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmpEnv = process.platform === "win32" ? {} : { TMPDIR: realpathSync("/tmp") };

// node:test files that cannot run without inputs prepared elsewhere; each runs in the job that
// prepares them. Every entry must stay tracked, so a rename cannot silently drop a test.
const nodeTestsNeedingPreparedInputs = new Map([
  [
    "tests/consumer/build-package.test.mjs",
    "packed package archive (SYPI_PACKED_PACKAGE); CI package job",
  ],
  [
    "tests/consumer/missing-native-asset.test.mjs",
    "hash-bound current archive (SYPI_CURRENT_ARCHIVE); local qualification",
  ],
  [
    "tests/consumer/private-forward-reopen.test.mjs",
    "hash-bound baseline archive (SYPI_BASELINE_ARCHIVE); local qualification",
  ],
  [
    "tests/unit/scripts/test.test.mjs",
    "reviewed supervisor input manifest; CI package job runs its named cases",
  ],
  ["tests/consumer/rust-peer.test.mjs", "rustc on PATH; explicitly selected local cell"],
  ["tests/unit/bench/startup.test.mjs", "packed runtime workload inputs; measurement runs"],
  [
    "tests/unit/bench/context-workload.test.mjs",
    "packed runtime workload inputs; measurement runs",
  ],
  [
    "tests/unit/bench/history-reopen-workload.test.mjs",
    "packed runtime workload inputs; measurement runs",
  ],
  [
    "tests/unit/bench/task-cost-workload.test.mjs",
    "packed runtime workload inputs; measurement runs",
  ],
  [
    "tests/unit/bench/tool-output-workload.test.mjs",
    "packed runtime workload inputs; measurement runs",
  ],
]);

function nodeTestFiles() {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "*.test.mjs"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  const stale = [...nodeTestsNeedingPreparedInputs.keys()].filter(
    (path) => !tracked.includes(path),
  );
  if (stale.length > 0)
    throw new Error(`test-unit: excluded node:test files not tracked: ${stale.join(", ")}`);
  return tracked.filter((path) => !nodeTestsNeedingPreparedInputs.has(path)).toSorted();
}

// A run that leaves test files out says which and why, so a pass is not read as covering them.
function listSkipped(withNodeTests) {
  const unitRoot = join(root, "tests/unit");
  const perf = existsSync(unitRoot)
    ? readdirSync(unitRoot, { recursive: true })
        .filter((path) => /\.perf\.test\.tsx?$/u.test(path))
        .map((path) => [
          `tests/unit/${path.replaceAll("\\", "/")}`,
          "timing budget; run alone with pnpm run test:perf",
        ])
    : [];
  const skipped = [
    ...(withNodeTests ? nodeTestsNeedingPreparedInputs : []),
    ...perf.toSorted(([a], [b]) => (a < b ? -1 : 1)),
  ];
  if (skipped.length > 0)
    console.error(
      `test-unit: ${skipped.length} test files are not run here:\n` +
        skipped.map(([path, why]) => `  ${path}: ${why}`).join("\n"),
    );
}

if (process.argv[2] === "--node") {
  const files = nodeTestFiles();
  if (process.argv.includes("--list")) {
    console.log(files.join("\n"));
    process.exit(0);
  }
  listSkipped(true);
  const result = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--test",
      "--test-concurrency=1",
      // A hang guard only: on this Node it caps each whole test file, not just a test.
      "--test-timeout=300000",
      ...files,
    ],
    { cwd: root, stdio: "inherit", env: { ...process.env, ...tmpEnv } },
  );
  process.exit(result.status ?? 1);
}

const catalog = JSON.parse(readFileSync(join(root, "catalog/packages.json"), "utf8"));
const missing = catalog.packages
  .map((entry) => `.cache/catalog/sypi-${entry.id}-${entry.version}.tgz`)
  .filter((path) => !existsSync(join(root, path)));
if (missing.length > 0) {
  console.error(`test-unit: missing ${missing.join(", ")}\nRun \`pnpm run prepare:plugin-tests\`.`);
  process.exit(2);
}
// The plugin tests install the package-local archive next to each plugin, not the catalog copy.
const unpacked = catalog.packages
  .map((entry) => `plugins/${entry.id}/sypi-${entry.id}-${entry.version}.tgz`)
  .filter((path) => !existsSync(join(root, path)));
if (unpacked.length > 0) {
  console.error(
    `test-unit: missing ${unpacked.join(", ")}\nRun \`pnpm run prepare:plugin-tests\`.`,
  );
  process.exit(2);
}

// These update suites retain real process/effect leases for up to 10 s. Competing transforms
// and plugin spawns can exhaust those leases before the draining assertions observe the run.
// Keep the real timing contract and isolate the suites instead of extending their deadlines.
const serialFiles = [
  "tests/unit/runtime/service/plugin-update.test.ts",
  "tests/unit/runtime/service/plugin-permissions.test.ts",
];
// `--lane NAME` pairs pick lanes of the full run; anything else is a Vitest argument.
const laneNames = ["base", "client", "serial"];
const argv = process.argv.slice(2);
const pickedLanes = [];
for (let index = argv.indexOf("--lane"); index !== -1; index = argv.indexOf("--lane")) {
  const [, name] = argv.splice(index, 2);
  if (name === undefined || !laneNames.includes(name)) {
    console.error(`test-unit: --lane takes one of ${laneNames.join(", ")}`);
    process.exit(2);
  }
  pickedLanes.push(name);
}
let shard;
const shardIndex = argv.indexOf("--shard");
if (shardIndex !== -1 && pickedLanes.length > 0) {
  [, shard] = argv.splice(shardIndex, 2);
  if (shard === undefined) {
    console.error("test-unit: --shard takes INDEX/COUNT");
    process.exit(2);
  }
}
let affected;
const filesIndex = argv.indexOf("--files");
if (filesIndex !== -1) {
  const [, path] = argv.splice(filesIndex, 2);
  if (path === undefined || pickedLanes.length === 0) {
    console.error("test-unit: --files takes a selection file and narrows picked --lane lanes");
    process.exit(2);
  }
  const selection = JSON.parse(readFileSync(path, "utf8"));
  if (selection.scope === "affected") affected = selection.files;
  else if (selection.scope !== "full") {
    console.error(`test-unit: ${path} is not a unit selection`);
    process.exit(2);
  }
}
if (pickedLanes.length > 0 && argv.length > 0) {
  console.error("test-unit: --lane selects whole lanes; pass Vitest arguments without it");
  process.exit(2);
}
// Vitest runs from the repository root (or the client dir) and filters by substring, so a path
// spelled relative to the caller's directory ("../tests/...") would match nothing: re-spell
// every existing path argument relative to the repository.
const args = argv.map((arg) => {
  if (arg.startsWith("-") || !existsSync(arg)) return arg;
  const inside = relative(root, realpathSync(arg));
  return inside.startsWith("..") || isAbsolute(inside) ? arg : inside;
});
// SYPI_UNIT_WORKERS wins; otherwise leave the cores the machine's current load already uses.
const workers =
  process.env["SYPI_UNIT_WORKERS"] ??
  String(Math.min(6, Math.max(1, availableParallelism() - Math.ceil(loadavg()[0] ?? 0))));
// The client runs under its own config: JSX, its setup file (which keeps tests off the host's
// multiplexer), its timeout and its perf exclusion. Explicit client paths go there too. The
// shared base config excludes the client tests, so a substring filter can never reach them.
const client = (selection) => ({
  workers,
  config: "apps/sypi/vitest.config.ts",
  cwd: join(root, "apps/sypi"),
  selection,
});
const clientRoot = join(root, "tests/unit/sypi");
// A path inside the client tests (any spelling) becomes relative to the repository; flags and other paths stay as is.
const clientPath = (arg) => {
  if (arg.startsWith("-")) return undefined;
  const inside = relative(clientRoot, resolve(arg));
  return inside.startsWith("..") || isAbsolute(inside) ? undefined : relative(root, resolve(arg));
};
const clientArgs = args.map(clientPath);
if (clientArgs.some((arg) => arg !== undefined) && clientArgs.some((arg) => arg === undefined)) {
  console.error(
    "test-unit: pass client paths (tests/unit/sypi) on their own; other arguments would run them, or the rest of the repository, outside the client config",
  );
  process.exit(2);
}
const lanes = args.length
  ? clientArgs.every((arg) => arg !== undefined)
    ? [client(clientArgs)]
    : [{ workers, selection: args }]
  : Object.entries({
      base: {
        workers,
        selection: [...serialFiles.flatMap((path) => ["--exclude", path]), "tests", "plugins"],
      },
      client: client([]),
      serial: { workers: "1", selection: serialFiles },
    })
      .filter(([name]) => pickedLanes.length === 0 || pickedLanes.includes(name))
      .flatMap(([name, lane]) => {
        // A shard of a small affected-only selection may hold no file at all.
        const sharded = (selection) =>
          shard === undefined || name === "serial"
            ? selection
            : ["--shard", shard, "--passWithNoTests", ...selection];
        if (affected === undefined) return [{ ...lane, selection: sharded(lane.selection) }];
        const files = affected.filter((path) =>
          name === "client"
            ? inClient(path)
            : name === "serial"
              ? serialFiles.includes(path)
              : !inClient(path) && !serialFiles.includes(path),
        );
        console.log(`test-unit: ${name} lane, affected-only: ${files.length} test files`);
        return files.length === 0 ? [] : [{ ...lane, selection: sharded(files) }];
      });
function inClient(path) {
  return path.startsWith("tests/unit/sypi/");
}

let status = 0;
for (const lane of lanes) {
  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--config",
      join(root, lane.config ?? "vitest.base.ts"),
      // node:test files share the `.test.` name; they run through their own lanes.
      "--exclude",
      "**/*.mjs",
      "--maxWorkers",
      lane.workers,
      ...lane.selection,
    ],
    {
      cwd: lane.cwd ?? root,
      stdio: "inherit",
      env: { ...process.env, ...tmpEnv },
    },
  );
  if (result.status !== 0) status = result.status ?? 1;
}
process.exit(status);
