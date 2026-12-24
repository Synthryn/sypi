import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const serialFiles = [
  "tests/unit/runtime/service/plugin-update.test.ts",
  "tests/unit/runtime/service/plugin-permissions.test.ts",
];

function run(args = [], exits = [0, 0, 0], workers = "3") {
  const root = mkdtempSync(join(tmpdir(), "sypi-unit-lanes-"));
  try {
    for (const path of ["scripts", "catalog", "node_modules/vitest", "apps/sypi"])
      mkdirSync(join(root, path), { recursive: true });
    copyFileSync(
      new URL("../../../scripts/test-unit.mjs", import.meta.url),
      join(root, "scripts/test-unit.mjs"),
    );
    writeFileSync(join(root, "catalog/packages.json"), JSON.stringify({ packages: [] }));
    // Stand in only for Vitest: exercise the real runner's process dispatch and exit handling.
    writeFileSync(
      join(root, "node_modules/vitest/vitest.mjs"),
      `import { appendFileSync, existsSync, readFileSync } from "node:fs";
const log = ${JSON.stringify(join(root, "calls.jsonl"))};
const prior = existsSync(log) ? readFileSync(log, "utf8").trim().split("\\n").length : 0;
appendFileSync(log, JSON.stringify(process.argv.slice(2)) + "\\n");
process.exit(${JSON.stringify(exits)}[prior] ?? 0);
`,
    );
    const result = spawnSync(process.execPath, [join(root, "scripts/test-unit.mjs"), ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      env:
        workers === undefined
          ? Object.fromEntries(
              Object.entries(process.env).filter(([key]) => key !== "SYPI_UNIT_WORKERS"),
            )
          : { ...process.env, SYPI_UNIT_WORKERS: workers },
    });
    assert.ifError(result.error);
    const log = join(root, "calls.jsonl");
    const calls = existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          // Each run has its own temporary root; compare invocations across runs without it.
          .map((line) => JSON.parse(line.replaceAll(root, "<root>")))
      : [];
    return { status: result.status, calls, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("full unit run excludes lease-heavy suites from the pool and runs them once serially", () => {
  const result = run();
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 3);
  const [parallel, client, serial] = result.calls;
  assert.equal(parallel[parallel.indexOf("--maxWorkers") + 1], "3");
  assert.equal(serial[serial.indexOf("--maxWorkers") + 1], "1");
  assert.deepEqual(parallel.slice(-2), ["tests", "plugins"]);
  assert.match(parallel[parallel.indexOf("--config") + 1], /vitest\.base\.ts$/u);
  assert.match(client[client.indexOf("--config") + 1], /apps\/sypi\/vitest\.config\.ts$/u);
  assert.deepEqual(serial.slice(-2), serialFiles);
  for (const file of serialFiles) {
    assert.equal(parallel.filter((arg) => arg === file).length, 1);
    assert.equal(parallel[parallel.indexOf(file) - 1], "--exclude");
  }
});

const poolSize = (result) => Number(result.calls[0][result.calls[0].indexOf("--maxWorkers") + 1]);

void test("SYPI_UNIT_WORKERS wins; unset, workers follow machine load within 1..6", () => {
  assert.equal(poolSize(run([], [0, 0, 0], "5")), 5);
  const derived = poolSize(run([], [0, 0, 0], undefined));
  assert.ok(Number.isInteger(derived) && derived >= 1 && derived <= 6, String(derived));
});

void test("any lane failure remains a failure while every lane executes", () => {
  for (const exits of [
    [7, 0, 0],
    [0, 6, 0],
    [0, 0, 8],
  ]) {
    const result = run([], exits);
    assert.equal(result.calls.length, 3);
    assert.equal(
      result.status,
      exits.find((status) => status !== 0),
      result.output,
    );
  }
});

void test("CI's lane split runs exactly the full run's invocations, each once", () => {
  const full = run().calls;
  const split = [
    ...run(["--lane", "base", "--lane", "serial"]).calls,
    ...run(["--lane", "client"]).calls,
  ];
  assert.equal(split.length, full.length);
  assert.deepEqual(
    split.map((call) => JSON.stringify(call)).toSorted(),
    full.map((call) => JSON.stringify(call)).toSorted(),
  );
  const serial = run(["--lane", "serial"]);
  assert.equal(serial.status, 0, serial.output);
  assert.deepEqual(serial.calls, [full[2]]);
});

void test("a shard reaches the base and client lanes, never the serial one", () => {
  const [base, client, serial] = run([]).calls;
  const sharded = run(["--lane", "base", "--lane", "client", "--lane", "serial", "--shard", "2/3"]);
  assert.equal(sharded.status, 0, sharded.output);
  const flags = ["--shard", "2/3", "--passWithNoTests"];
  for (const [index, whole] of [base, client].entries()) {
    const call = sharded.calls[index];
    const at = call.indexOf("--shard");
    assert.deepEqual(call.slice(at, at + 3), flags);
    assert.deepEqual(call.toSpliced(at, 3), whole);
  }
  assert.deepEqual(sharded.calls[2], serial);
});

void test("a picked lane's failure is the run's exit status", () => {
  const result = run(["--lane", "base", "--lane", "serial"], [0, 9]);
  assert.equal(result.calls.length, 2);
  assert.equal(result.status, 9, result.output);
});

void test("an unknown lane, or a lane mixed with Vitest arguments, is refused before any run", () => {
  for (const args of [["--lane", "pool"], ["--lane"], ["--lane", "base", "-t", "exit"]]) {
    const result = run(args);
    assert.equal(result.status, 2, result.output);
    assert.match(result.output, /--lane/u);
    assert.deepEqual(result.calls, []);
  }
});

void test("an affected-only selection narrows each picked lane to its own files and skips empty lanes", () => {
  const dir = mkdtempSync(join(tmpdir(), "sypi-unit-selection-"));
  try {
    const selection = (value) => {
      const path = join(dir, `${Math.random()}.json`);
      writeFileSync(path, JSON.stringify(value));
      return path;
    };
    const files = [
      "plugins/memory/test/store.test.ts",
      serialFiles[1],
      "tests/unit/runtime/turns.test.ts",
      "tests/unit/sypi/shell/idle.test.tsx",
    ];
    const affected = selection({ scope: "affected", files });
    const base = run(["--files", affected, "--lane", "base", "--lane", "serial"]);
    assert.equal(base.status, 0, base.output);
    assert.equal(base.calls.length, 2);
    assert.deepEqual(base.calls[0].slice(-2), [files[0], files[2]]);
    assert.ok(!base.calls[0].includes("tests") && !base.calls[0].includes(files[3]));
    assert.deepEqual(base.calls[1].slice(-1), [serialFiles[1]]);
    const client = run(["--files", affected, "--lane", "client"]);
    assert.equal(client.calls.length, 1);
    assert.match(client.calls[0][client.calls[0].indexOf("--config") + 1], /apps\/sypi\//u);
    assert.deepEqual(client.calls[0].slice(-1), [files[3]]);
    // A lane none of the files belong to does not run, and says so.
    const none = run(["--files", selection({ scope: "affected", files: [] }), "--lane", "client"]);
    assert.equal(none.status, 0, none.output);
    assert.deepEqual(none.calls, []);
    assert.match(none.output, /client lane, affected-only: 0 test files/u);
    // A full selection is the unnarrowed lane.
    const full = selection({ scope: "full", reasons: ["staging"] });
    assert.deepEqual(run(["--files", full, "--lane", "base"]).calls, run(["--lane", "base"]).calls);
    // An unreadable selection, or one without picked lanes, is refused before any run.
    for (const args of [
      ["--files", selection({ files }), "--lane", "base"],
      ["--files", affected],
    ]) {
      const refused = run(args);
      assert.equal(refused.status, 2, refused.output);
      assert.deepEqual(refused.calls, []);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("explicit Vitest selectors retain one invocation that never reaches client tests", () => {
  const args = [serialFiles[0], "--testNamePattern", "managed replacement"];
  const result = run(args);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 1);
  const [call] = result.calls;
  assert.deepEqual(call.slice(-args.length), args);
  assert.match(call[call.indexOf("--config") + 1], /vitest\.base\.ts$/u);
  assert.equal(call.includes(serialFiles[1]), false);
});

void test("an explicit client path, however spelled, runs only under the client config", () => {
  for (const path of [
    "tests/unit/sypi/features/panes/panes.test.tsx",
    "./tests/unit/sypi/features/panes/panes.test.tsx",
  ]) {
    const result = run([path]);
    assert.equal(result.status, 0, result.output);
    assert.equal(result.calls.length, 1);
    const [call] = result.calls;
    assert.match(call[call.indexOf("--config") + 1], /apps\/sypi\/vitest\.config\.ts$/u);
    assert.equal(call.at(-1), "tests/unit/sypi/features/panes/panes.test.tsx");
  }
});

void test("a client path mixed with other arguments is refused before any run", () => {
  const result = run(["tests/unit/sypi/features/panes/panes.test.tsx", "-t", "exit"]);
  assert.equal(result.status, 2);
  assert.match(result.output, /client paths/u);
  assert.deepEqual(result.calls, []);
});

void test("node lane selects every tracked node:test file except those needing prepared inputs", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "*.test.mjs"], {
    cwd: new URL("../../..", import.meta.url),
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  const selected = execFileSync(
    process.execPath,
    [new URL("../../../scripts/test-unit.mjs", import.meta.url).pathname, "--node", "--list"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
  const excluded = tracked.filter((path) => !selected.includes(path));
  assert.deepEqual(excluded.toSorted(), [
    "tests/consumer/build-package.test.mjs",
    "tests/consumer/missing-native-asset.test.mjs",
    "tests/consumer/private-forward-reopen.test.mjs",
    "tests/consumer/rust-peer.test.mjs",
    "tests/unit/bench/context-workload.test.mjs",
    "tests/unit/bench/history-reopen-workload.test.mjs",
    "tests/unit/bench/startup.test.mjs",
    "tests/unit/bench/task-cost-workload.test.mjs",
    "tests/unit/bench/tool-output-workload.test.mjs",
    "tests/unit/scripts/test.test.mjs",
  ]);
  assert.equal(selected.length, tracked.length - excluded.length);
});
