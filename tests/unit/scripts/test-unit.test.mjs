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
  "packages/runtime/src/service/plugin-update.test.ts",
  "packages/runtime/src/service/plugin-permissions.test.ts",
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
      timeout: 10000,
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
          .map((line) => JSON.parse(line))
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
  assert.deepEqual(parallel.slice(-5), ["packages", "test", "tests", "plugins", "bench"]);
  assert.equal(parallel[parallel.indexOf("apps/**") - 1], "--exclude");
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

void test("explicit Vitest selectors retain one invocation that never reaches client tests", () => {
  const args = [serialFiles[0], "--testNamePattern", "managed replacement"];
  const result = run(args);
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.length, 1);
  const [call] = result.calls;
  assert.deepEqual(call.slice(-args.length), args);
  assert.equal(call[call.indexOf("apps/**") - 1], "--exclude");
  assert.equal(call.includes(serialFiles[1]), false);
});

void test("an explicit client path, however spelled, runs only under the client config", () => {
  for (const path of [
    "apps/sypi/src/features/panes/panes.test.tsx",
    "./apps/sypi/src/features/panes/panes.test.tsx",
  ]) {
    const result = run([path]);
    assert.equal(result.status, 0, result.output);
    assert.equal(result.calls.length, 1);
    const [call] = result.calls;
    assert.match(call[call.indexOf("--config") + 1], /apps\/sypi\/vitest\.config\.ts$/u);
    assert.equal(call.at(-1), "src/features/panes/panes.test.tsx");
  }
});

void test("a client path mixed with other arguments is refused before any run", () => {
  const result = run(["apps/sypi/src/features/panes/panes.test.tsx", "-t", "exit"]);
  assert.equal(result.status, 2);
  assert.match(result.output, /client paths/u);
  assert.deepEqual(result.calls, []);
});

void test("node lane selects every tracked node:test file except those needing prepared inputs", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "*.test.mjs"], {
    cwd: new URL("..", import.meta.url),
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
    "bench/context-workload.test.mjs",
    "bench/history-reopen-workload.test.mjs",
    "bench/startup.test.mjs",
    "bench/task-cost-workload.test.mjs",
    "bench/tool-output-workload.test.mjs",
    "scripts/test.test.mjs",
    "tests/consumer/build-package.test.mjs",
    "tests/consumer/missing-native-asset.test.mjs",
    "tests/consumer/private-forward-reopen.test.mjs",
  ]);
  assert.equal(selected.length, tracked.length - excluded.length);
});
