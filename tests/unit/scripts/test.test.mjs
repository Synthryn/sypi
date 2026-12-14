import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const HELPER = join(ROOT, "scripts", "test.mjs");

function runHelper(
  args,
  {
    env = {},
    timeoutMs = 20_000,
    processScope = true,
    helper = HELPER,
    cwd = ROOT,
    onCleanupRefusal,
    interruptWhen,
  } = {},
) {
  return new Promise((resolve, reject) => {
    const scopeArgs = processScope ? ["--process-scope", "group"] : [];
    const child = spawn(process.execPath, [helper, ...scopeArgs, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    void interruptWhen?.then(
      () => child.exitCode === null && child.signalCode === null && child.kill("SIGTERM"),
    );
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cleanupRefusalObserved = false;
    let cleanupRefusalObservation;
    let cleanupRefusalObserverError;
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
      if (!onCleanupRefusal || cleanupRefusalObserved) return;
      const prefix = "selected-test: cleanup-refusal ";
      const start = stderr.indexOf(prefix);
      const end = start < 0 ? -1 : stderr.indexOf("\n", start);
      if (end < 0) return;
      cleanupRefusalObserved = true;
      try {
        cleanupRefusalObservation = onCleanupRefusal(stderr.slice(start, end));
      } catch (error) {
        cleanupRefusalObserverError = String(error);
      }
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        timedOut,
        stdout,
        stderr,
        ...(cleanupRefusalObserved ? { cleanupRefusalObservation } : {}),
        ...(cleanupRefusalObserverError ? { cleanupRefusalObserverError } : {}),
      });
    });
  });
}

function fixtureDirectory() {
  return mkdtempSync(join(ROOT, "tests", "helpers", ".selected-supervisor-"));
}

function testSource(body, extraImports = "") {
  return `import { it } from "vitest";\nimport { readFileSync, writeFileSync } from "node:fs";\nimport { spawn } from "node:child_process";\n${extraImports}\n${body}\n`;
}

function preparedExternalArgs() {
  const closure = process.env["SYPI_SUPERVISOR_TEST_EXTERNAL_INPUTS"];
  assert.ok(
    closure && existsSync(closure),
    "bootstrap product setup requires reviewed external input preparation",
  );
  return ["--external-inputs", closure];
}

void test("rejects malformed and oversized reports before qualification", async () => {
  for (const report of ["{", "x".repeat(4 * 1024 * 1024 + 1)]) {
    const root = await s00Fixture();
    try {
      rmSync(join(root, "node_modules"));
      await mkdir(join(root, "node_modules/vitest"), { recursive: true });
      const runner = join(root, "node_modules/vitest/vitest.mjs");
      writeFileSync(join(root, "node_modules/vitest/package.json"), '{"version":"4.1.10"}');
      writeFileSync(
        runner,
        `import {writeFileSync} from "node:fs";writeFileSync(process.env.SYPI_SELECTED_REPORT,${JSON.stringify(report)});`,
      );
      const closure = join(root, "js-inputs.json");
      writeFileSync(
        closure,
        JSON.stringify([
          {
            id: realpathSync(runner),
            sha256: createHash("sha256").update(readFileSync(runner)).digest("hex"),
          },
        ]),
      );
      const file = "tests/unit/protocol/report-refusal.test.ts";
      writeFileSync(join(root, file), testSource('it("required report case",()=>{});'));
      const args = ["--files", file, "--deadline-ms", "20000", "--external-inputs", closure];
      const result = await runHelper(args, { helper: join(root, "scripts/test.mjs"), cwd: root });
      assert.notEqual(result.code, 0);
      assert.match(
        result.stderr,
        report.length > 4 * 1024 * 1024 ? /runner report exceeded/u : /JSON/u,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

void test("candidate states cover dirty imported inputs and ignore dirty files outside the closure", async () => {
  const root = await s00Fixture();
  const dir = "tests/unit/protocol";
  const file = `${dir}/candidate-states.test.ts`;
  const names = ["inside-staged", "inside-unstaged", "outside-staged", "outside-unstaged"];
  try {
    for (const name of [...names, "outside-split"])
      writeFileSync(join(root, dir, `${name}.ts`), "export const value = 1;\n");
    writeFileSync(
      join(root, file),
      testSource(
        'it("reads both inside inputs",()=>{if(staged+unstaged!==4)throw new Error("stale input");});',
        'import { value as staged } from "./inside-staged.ts"; import { value as unstaged } from "./inside-unstaged.ts";',
      ),
    );
    gitIn(root, ["add", "--", dir]);
    gitIn(root, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "base"]);
    for (const name of [...names, "outside-split"])
      writeFileSync(join(root, dir, `${name}.ts`), "export const value = 2;\n");
    gitIn(root, [
      "add",
      "--",
      `${dir}/inside-staged.ts`,
      `${dir}/outside-staged.ts`,
      `${dir}/outside-split.ts`,
    ]);
    // A split outside the closure would be refused if the whole-tree diffs were not intersected.
    writeFileSync(join(root, dir, "outside-split.ts"), "export const value = 3;\n");

    const result = await runHelper(["--files", file, "--deadline-ms", "20000"], {
      helper: join(root, "scripts/test.mjs"),
      cwd: root,
      timeoutMs: 25000,
    });
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    const receipt = result.stdout
      .split("\n")
      .find((line) => line.startsWith("selected-test: input-closure "));
    const inputs = JSON.parse(receipt?.slice(receipt.indexOf(" inputs=") + 8) ?? "[]");
    const states = new Map(inputs.map((item) => [relative(root, item.id), item.candidate]));
    assert.equal(states.get(file), "head", receipt);
    assert.equal(states.get(`${dir}/inside-staged.ts`), "staged", receipt);
    assert.equal(states.get(`${dir}/inside-unstaged.ts`), "worktree", receipt);
    for (const name of ["outside-staged", "outside-unstaged", "outside-split"])
      assert.equal(states.has(`${dir}/${name}.ts`), false, receipt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function recordNestedResult(directory, result) {
  writeFileSync(
    join(directory, "nested-helper.json"),
    JSON.stringify(
      {
        code: result.code,
        signal: result.signal,
        timedOut: result.timedOut,
        stdout: result.stdout.slice(-16_384),
        stderr: result.stderr.slice(-16_384),
        cleanupRefusalObservation: result.cleanupRefusalObservation ?? null,
        cleanupRefusalObserverError: result.cleanupRefusalObserverError ?? null,
      },
      null,
      2,
    ),
  );
}

function git(args, env = {}) {
  const result = spawnSync("git", ["-C", ROOT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
}

function gitIn(root, args) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

async function s00Fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-s00-lanes-"));
  try {
    for (const path of [
      "scripts",
      "tests/unit/protocol",
      "tests/unit/client",
      "tests/unit/plugin-sdk",
      "tests/consumer",
      "tests/platform",
      "tests/integration",
      "tests/unit/bench",
      "plugins/memory/test",
      "plugins/notifications/test",
    ]) {
      await mkdir(join(root, path), { recursive: true });
    }
    for (const path of [
      "scripts/test.mjs",
      "scripts/test.config.mjs",
      "scripts/short-temp.mjs",
      "vitest.base.ts",
      "package.json",
      "pnpm-lock.yaml",
    ]) {
      copyFileSync(join(ROOT, path), join(root, path));
    }
    symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"), "dir");
    gitIn(root, ["init", "--quiet"]);
    gitIn(root, [
      "add",
      "--",
      "scripts/test.mjs",
      "scripts/test.config.mjs",
      "scripts/short-temp.mjs",
      "vitest.base.ts",
      "package.json",
      "pnpm-lock.yaml",
    ]);
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

// Resolves when the test body reports, with its private token, that it reached the given point.
async function bodyReached() {
  const token = randomUUID();
  let resolveReached;
  const reached = new Promise((resolve) => (resolveReached = resolve));
  const server = createServer((connection) => {
    let received = "";
    connection.setEncoding("utf8");
    connection.on("data", (chunk) => (received += chunk));
    connection.once("end", () => received === token && resolveReached());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    reached,
    report: `connect(${address.port}, "127.0.0.1").end(${JSON.stringify(token)});`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Interrupt only once the body recorded its child and that child runs: the deadline is a hang guard.
function ownedChildRunning(peer, reached) {
  return Promise.all([peer.connected, reached.reached]);
}

// `exitsAlone: false` keeps the descendant until a signal ends it, so a control cannot pass on
// the descendant leaving by itself.
async function selfReleasingChild({ exitsAlone = true } = {}) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  let socket;
  let exitObserved = false;
  let resolveConnected;
  const connected = new Promise((resolve) => (resolveConnected = resolve));
  const closed = new Promise((resolve) =>
    server.once("connection", (connection) => {
      socket = connection;
      resolveConnected();
      connection.once("close", () => {
        exitObserved = true;
        resolve();
      });
      connection.resume();
    }),
  );
  return {
    // Resolves once the descendant runs, so a test can act on readiness instead of elapsed time.
    connected,

    program: !exitsAlone
      ? `const socket = require("node:net").connect(${address.port}, "127.0.0.1"); socket.on("error", () => process.exit(1));`
      : `const socket = require("node:net").connect(${address.port}, "127.0.0.1"); socket.on("error", () => process.exit(1)); socket.on("connect", () => setTimeout(() => process.exit(0), 5500));`,
    async cleanup(expectedChild) {
      if (expectedChild) {
        const controller = new AbortController();
        await Promise.race([
          closed,
          delay(10_000, undefined, { signal: controller.signal }).catch(() => {}),
        ]);
        controller.abort();
      }
      const naturallyClosed = exitObserved;
      socket?.destroy();
      await new Promise((resolve) => server.close(resolve));
      if (expectedChild)
        assert.equal(naturallyClosed, true, "self-releasing fixture cleanup incomplete");
    },
  };
}

void test("runs only the literal selected file and case; lifecycle code stays out", async (t) => {
  const dir = fixtureDirectory();
  const bin = join(dir, "bin");
  const marker = join(dir, "selected.marker");
  const neighboringMarker = join(dir, "neighbor.marker");
  const selected = join(dir, "requested[one].test.ts");
  const neighbor = join(dir, "neighbor.test.ts");
  const packageManagerMarker = join(dir, "pnpm.marker");
  const caseName = "literal [case] + prompt?";
  try {
    await mkdir(bin);
    writeFileSync(
      selected,
      testSource(
        `it(${JSON.stringify(caseName)}, async () => { const stateDir = process.env["SYPI_TEST_STATE_DIR"]; if (!stateDir) throw new Error("isolated test state is unavailable"); mkdirSync(stateDir, { recursive: true }); const stateFile = join(stateDir, "selection.json"); writeFileSync(stateFile, JSON.stringify({ value: "actual" })); if (JSON.parse(readFileSync(stateFile, "utf8")).value !== "actual") throw new Error("test state did not round-trip"); const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" }); const code = await new Promise((resolve) => child.once("close", resolve)); if (code !== 0) throw new Error("group-contained child failed"); writeFileSync(${JSON.stringify(marker)}, "ran"); }); it.todo("unselected todo case");`,
        `import { mkdirSync } from "node:fs"; import { join } from "node:path";`,
      ),
    );
    writeFileSync(
      neighbor,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(neighboringMarker)}, "ran"); throw new Error("neighbor was imported");`,
    );
    const pnpm = join(bin, "pnpm");
    writeFileSync(
      pnpm,
      `#!/bin/sh\nprintf ran > ${JSON.stringify(packageManagerMarker)}\nexit 91\n`,
    );
    await chmod(pnpm, 0o755);

    const result = await runHelper(
      [
        "--files",
        selected,
        "--case",
        caseName,
        "--deadline-ms",
        "20000",
        ...preparedExternalArgs(),
      ],
      { env: { PATH: `${bin}${delimiter}${process.env.PATH}` } },
    );
    if (result.code !== 0) t.diagnostic(`${result.stdout}\n${result.stderr}`);
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /files=.*requested\[one\]\.test\.ts/u);
    assert.ok(result.stdout.includes(JSON.stringify({ name: caseName, status: "passed" })));
    assert.match(result.stdout, /input=[a-f0-9]{64}/u);
    assert.equal(readFileSync(marker, "utf8"), "ran");
    assert.equal(existsSync(neighboringMarker), false);
    assert.equal(existsSync(packageManagerMarker), false);
    const closureLine = result.stdout
      .split("\n")
      .find((line) => line.startsWith("selected-test: input-closure "));
    assert.ok(closureLine, result.stdout);
    assert.ok(closureLine.includes(join(ROOT, "tests/helpers/harness.setup.ts")), closureLine);
    assert.ok(closureLine.includes(join(ROOT, "tests/helpers/harness-cleanup.ts")), closureLine);
    t.diagnostic(closureLine);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("explicit S00 lanes preserve exact selection", async () => {
  const root = await s00Fixture();
  const helper = join(root, "scripts/test.mjs");
  const lanes = [
    "tests/unit/protocol",
    "tests/unit/client",
    "tests/unit/plugin-sdk",
    "tests/consumer",
    "tests/platform",
    "tests/integration",
    "tests/unit/bench",
    "plugins/memory/test",
    "plugins/notifications/test",
  ];
  const selections = lanes.map((lane) => {
    const file = `${lane}/selected.test.ts`;
    const sibling = `${lane}/unrequested.test.ts`;
    const name = `admits ${lane} [S00]`;
    const marker = join(root, `${lane}/selected.marker`);
    const siblingMarker = join(root, `${lane}/sibling.marker`);
    writeFileSync(
      join(root, file),
      `import { writeFileSync } from "node:fs";\nit(${JSON.stringify(name)}, () => { writeFileSync(${JSON.stringify(marker)}, "ran"); });\n`,
    );
    writeFileSync(
      join(root, sibling),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(siblingMarker)}, "imported"); throw new Error("unrequested sibling imported");\n`,
    );
    return { file, siblingMarker, marker, name };
  });

  try {
    // Admit every approved lane in one single-worker run; per-file markers prove
    // execution, while throwing siblings detect accidental discovery.
    const result = await runHelper(
      [...selections.flatMap(({ file }) => ["--files", file]), "--deadline-ms", "20000"],
      { helper, cwd: root, timeoutMs: 30_000 },
    );
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.ok(result.stdout.includes("config=vitest.base.ts"), result.stdout);
    assert.ok(
      result.stdout.includes("workers=1 process-scope=group deadline=20000ms"),
      result.stdout,
    );
    assert.ok(result.stdout.includes("runner=Vitest@4.1.10"), result.stdout);
    assert.match(
      result.stdout,
      /selected-test: passed files=.* cases=9 cleanup=.*process-group-only detached-escape=not-certified elapsed=\d+ms input=[a-f0-9]{64}/u,
    );
    const summary = result.stdout.match(/^selected-test: files=.* input=([a-f0-9]{64})$/mu);
    const passed = result.stdout.match(/selected-test: passed .* input=([a-f0-9]{64})/u);
    assert.equal(passed?.[1], summary?.[1], result.stdout);
    const receipt = result.stdout
      .split("\n")
      .find((line) => line.startsWith("selected-test: input-closure "));
    assert.match(receipt ?? "", /scope=group external=reviewed-prepared\/0 count=/u);
    assert.ok(selections.length > 0, "selections were made");
    for (const selected of selections) {
      assert.ok(
        result.stdout.includes(JSON.stringify({ name: selected.name, status: "passed" })),
        result.stdout,
      );
      assert.ok(receipt?.includes(join(root, selected.file)), result.stdout);
      assert.equal(readFileSync(selected.marker, "utf8"), "ran");
      assert.equal(existsSync(selected.siblingMarker), false);
    }

    const unknown = join(root, "future/runtime.test.ts");
    await mkdir(join(root, "future"), { recursive: true });
    writeFileSync(unknown, testSource('it("unapproved", () => {});'));
    const unapproved = await runHelper(["--files", "future/runtime.test.ts"], {
      helper,
      cwd: root,
    });
    assert.notEqual(unapproved.code, 0);
    assert.match(unapproved.stderr, /test root is not approved/u);

    for (const lane of ["tests/integration-neighbour", "tests/unrelated"]) {
      await mkdir(join(root, lane), { recursive: true });
      const file = `${lane}/unapproved.test.ts`;
      writeFileSync(join(root, file), testSource('it("unapproved neighbouring root", () => {});'));
      const refused = await runHelper(["--files", file], { helper, cwd: root });
      assert.notEqual(refused.code, 0);
      assert.match(refused.stderr, /test root is not approved/u);
    }

    await mkdir(join(root, "plugins/other/test"), { recursive: true });
    writeFileSync(
      join(root, "plugins/other/test/unapproved.test.ts"),
      testSource('it("unapproved plugin lane", () => {});'),
    );
    const unapprovedPlugin = await runHelper(["--files", "plugins/other/test/unapproved.test.ts"], {
      helper,
      cwd: root,
    });
    assert.notEqual(unapprovedPlugin.code, 0);
    assert.match(unapprovedPlugin.stderr, /test root is not approved/u);

    const missing = await runHelper(["--files", "tests/unit/protocol/missing.test.ts"], {
      helper,
      cwd: root,
    });
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr, /selected file does not exist/u);

    const unmatchedMarker = join(root, "tests/platform/unmatched.marker");
    writeFileSync(
      join(root, "tests/platform/unmatched.test.ts"),
      `import { writeFileSync } from "node:fs";\nit("available case", () => { writeFileSync(${JSON.stringify(unmatchedMarker)}, "ran"); });\n`,
    );
    const unmatched = await runHelper(
      [
        "--files",
        "tests/platform/unmatched.test.ts",
        "--case",
        "not the case",
        "--deadline-ms",
        "20000",
      ],
      { helper, cwd: root, timeoutMs: 30_000 },
    );
    assert.notEqual(unmatched.code, 0);
    assert.match(unmatched.stderr, /case did not match exactly/u);
    assert.equal(existsSync(unmatchedMarker), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("rejects missing, empty, glob, directory, and outside-root selections before running", async () => {
  const dir = fixtureDirectory();
  try {
    const invalid = [
      ["--case", "x"],
      ["--files", ""],
      ["--files", "tests/helpers/does-not-exist*.test.ts"],
      ["--files", "test"],
      ["--files", tmpdir()],
    ];
    for (const args of invalid) {
      const result = await runHelper(args);
      assert.notEqual(result.code, 0, args.join(" "));
      assert.equal(result.timedOut, false, args.join(" "));
    }
    const noScope = await runHelper(["--files", "tests/helpers/harness.test.ts"], {
      processScope: false,
    });
    assert.notEqual(noScope.code, 0);
    assert.match(noScope.stderr, /--process-scope group is required/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("unmatched and required skipped cases are failures", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "cases.test.ts");
  try {
    writeFileSync(
      file,
      testSource(
        `it("available case", () => {}); it.skip("required skipped case", () => {}); it.todo("required todo case");`,
      ),
    );
    const unmatched = await runHelper([
      "--files",
      file,
      "--case",
      "not the case",
      "--deadline-ms",
      "20000",
    ]);
    assert.notEqual(unmatched.code, 0);
    assert.match(unmatched.stderr, /case did not match exactly/u);

    const skipped = await runHelper([
      "--files",
      file,
      "--case",
      "required skipped case",
      "--deadline-ms",
      "20000",
    ]);
    assert.notEqual(skipped.code, 0);
    assert.match(skipped.stderr, /required case did not pass/u);

    const wholeFile = await runHelper(["--files", file, "--deadline-ms", "20000"]);
    assert.notEqual(wholeFile.code, 0);
    assert.match(wholeFile.stderr, /skipped, or todo/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("invalidates the result when imported production input changes", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "changes.test.ts");
  const imported = join(dir, "production-input.ts");
  try {
    writeFileSync(imported, 'export const value = "before";\n');
    writeFileSync(
      file,
      testSource(
        `it("changes imported input", () => { if (value !== "before") throw new Error("wrong import"); writeFileSync(${JSON.stringify(imported)}, 'export const value = "after";\\n'); });`,
        `import { value } from "./production-input.ts";`,
      ),
    );
    const result = await runHelper(["--files", file, "--deadline-ms", "20000"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /imported input changed or vanished during execution/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("generated inputs require frozen prepared provenance", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "generated.test.ts");
  const generated = join(dir, "dist", "value.js");
  const closure = join(dir, "prepared.json");
  try {
    await mkdir(join(dir, "dist"));
    writeFileSync(generated, "export const value = 42;\n");
    const source = (mutate = false) =>
      testSource(
        `it("reads generated input", () => {
        if (value !== 42) throw Error("wrong generated value");
        ${mutate ? `writeFileSync(${JSON.stringify(generated)}, "export const value = 43;\\n");` : ""}
      });`,
        'import { value } from "./dist/value.js";',
      );
    writeFileSync(file, source());
    const args = ["--files", file, "--deadline-ms", "20000"];
    const missing = await runHelper(args);
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr, /generated output lacks prepared provenance/u);
    writeFileSync(
      closure,
      JSON.stringify([
        {
          id: generated,
          sha256: createHash("sha256").update(readFileSync(generated)).digest("hex"),
        },
      ]),
    );
    const prepared = [...args, "--external-inputs", closure];
    const permitted = await runHelper(prepared);
    assert.equal(permitted.code, 0, permitted.stdout + permitted.stderr);
    writeFileSync(file, source(true));
    const changed = await runHelper(prepared);
    assert.notEqual(changed.code, 0);
    assert.match(changed.stderr, /imported input changed or vanished during execution/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("requires reviewed external closure and fingerprints inner CommonJS inputs", async (t) => {
  const dir = fixtureDirectory();
  const file = join(dir, "external.test.ts");
  const packageDir = join(dir, "node_modules", "sypi-selected-input");
  const entry = join(packageDir, "index.cjs");
  const inner = join(packageDir, "inner.cjs");
  const manifest = join(packageDir, "package.json");
  const closure = join(dir, "external-inputs.json");
  const marker = join(dir, "executed.marker");
  try {
    await mkdir(packageDir, { recursive: true });
    writeFileSync(manifest, '{"name":"sypi-selected-input","main":"index.cjs"}\n');
    writeFileSync(entry, 'module.exports = require("./inner.cjs");\n');
    writeFileSync(inner, 'module.exports = "before";\n');
    writeFileSync(
      closure,
      JSON.stringify(
        [manifest, entry, inner].map((id) => ({
          id,
          sha256: createHash("sha256").update(readFileSync(id)).digest("hex"),
        })),
      ),
    );
    const imports = 'import value from "sypi-selected-input";';
    writeFileSync(
      file,
      testSource(
        `it("reads external inner module", () => { if (value !== "before") throw new Error("wrong external input"); writeFileSync(${JSON.stringify(marker)}, "ran"); });`,
        imports,
      ),
    );
    const missing = await runHelper(["--files", file, "--deadline-ms", "20000"]);
    assert.notEqual(missing.code, 0);
    assert.match(
      missing.stdout + missing.stderr,
      /external input lacks reviewed prepared closure/u,
    );
    assert.equal(existsSync(marker), false, "identity refusal was swallowed before execution");

    const permitted = await runHelper([
      "--files",
      file,
      "--external-inputs",
      closure,
      "--deadline-ms",
      "20000",
    ]);
    assert.equal(permitted.code, 0, `${permitted.stdout}\n${permitted.stderr}`);
    assert.equal(readFileSync(marker, "utf8"), "ran");
    const receiptLine = permitted.stdout
      .split("\n")
      .find((line) => line.startsWith("selected-test: input-closure "));
    assert.ok(receiptLine?.includes(inner), permitted.stdout);
    t.diagnostic(receiptLine);

    writeFileSync(
      file,
      testSource(
        `it("changes external inner module", () => { if (value !== "before") throw new Error("wrong external input"); writeFileSync(${JSON.stringify(inner)}, 'module.exports = "after";\\n'); });`,
        imports,
      ),
    );
    const changed = await runHelper([
      "--files",
      file,
      "--external-inputs",
      closure,
      "--deadline-ms",
      "20000",
    ]);
    assert.notEqual(changed.code, 0);
    assert.match(changed.stderr, /imported input changed or vanished during execution/u);

    const native = join(packageDir, "unsupported.node");
    writeFileSync(native, "not an admitted native artifact");
    writeFileSync(
      closure,
      JSON.stringify([
        { id: native, sha256: createHash("sha256").update(readFileSync(native)).digest("hex") },
      ]),
    );
    const unsupported = await runHelper(["--files", file, "--external-inputs", closure]);
    assert.notEqual(unsupported.code, 0);
    assert.match(unsupported.stderr, /native artifact requires a named direct runner/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("refuses a prepared closure over 5000 identities before running", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "capped.test.ts");
  const marker = join(dir, "executed.marker");
  const closure = join(dir, "external-inputs.json");
  try {
    writeFileSync(
      file,
      testSource(`it("runs", () => { writeFileSync(${JSON.stringify(marker)}, "ran"); });`),
    );
    const entry = (index) => ({ id: join(dir, `${index}.js`), sha256: "0".repeat(64) });
    writeFileSync(
      closure,
      JSON.stringify(Array.from({ length: 5001 }, (_, index) => entry(index))),
    );
    const result = await runHelper(["--files", file, "--external-inputs", closure]);
    assert.notEqual(result.code, 0);
    assert.match(
      result.stderr,
      /prepared closure must contain between 1 and 5000 file identities/u,
    );
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fails the run when tested code catches an input guard refusal", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "caught.test.ts");
  const packageDir = join(dir, "node_modules", "sypi-caught-input");
  const entry = join(packageDir, "index.cjs");
  const manifest = join(packageDir, "package.json");
  const closure = join(dir, "external-inputs.json");
  try {
    await mkdir(packageDir, { recursive: true });
    writeFileSync(manifest, '{"name":"sypi-caught-input","main":"index.cjs"}\n');
    writeFileSync(entry, 'module.exports = "loaded";\n');
    writeFileSync(
      closure,
      JSON.stringify(
        [manifest, entry].map((id) => ({
          id,
          sha256: createHash("sha256").update(readFileSync(id)).digest("hex"),
        })),
      ),
    );
    // The test passes whether or not the import is refused, like product code that degrades.
    writeFileSync(
      file,
      testSource(
        `it("degrades when the input is unavailable", async () => { try { await import("sypi-caught-input"); } catch {} });`,
      ),
    );
    const missing = await runHelper(["--files", file, "--deadline-ms", "20000"]);
    assert.notEqual(missing.code, 0, missing.stdout + missing.stderr);
    assert.match(
      missing.stderr,
      /input guard refused 1 external input\(s\).*external input lacks reviewed prepared closure: [^;]*sypi-caught-input[^;]*index\.cjs.*--external-inputs <file>.*SYPI_TEST_EXTERNAL_INPUTS/u,
    );

    const permitted = await runHelper([
      "--files",
      file,
      "--external-inputs",
      closure,
      "--deadline-ms",
      "20000",
    ]);
    assert.equal(permitted.code, 0, permitted.stdout + permitted.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test(
  "timeout refuses detached pipe-holding escape and preserves unrelated sentinel",
  { skip: process.platform === "win32" },
  async () => {
    const dir = fixtureDirectory();
    const file = join(dir, "hangs.test.ts");
    const childPidFile = join(dir, "descendant.pid");
    const peer = await selfReleasingChild();
    const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    try {
      writeFileSync(
        file,
        testSource(
          `it("never settles", async () => { const child = spawn(process.execPath, ["-e", ${JSON.stringify(peer.program)}], { detached: true, stdio: "inherit" }); writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid)); await new Promise(() => {}); });`,
        ),
      );
      const result = await runHelper(["--files", file, "--deadline-ms", "3500"], {
        timeoutMs: 10_000,
      });
      assert.equal(result.timedOut, false, result.stderr);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /unsupported process escape observed/u);
      assert.match(result.stderr, /timeout=yes/u);
      assert.match(result.stderr, /stdio=(?:naturally-closed|forced-closed)/u);
      assert.match(result.stderr, /escaped identities unverified\/incomplete/u);
      const descendant = Number(readFileSync(childPidFile, "utf8"));
      assert.equal(isAlive(descendant), true, "unverifiable escaped PID was signaled");
      assert.equal(isAlive(unrelated.pid), true, "unrelated sentinel was killed");
    } finally {
      unrelated.kill("SIGKILL");
      await new Promise((resolve) => unrelated.once("close", resolve));
      await peer.cleanup(existsSync(childPidFile));
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

void test(
  "refuses group signaling after owner exit; permits live-owner timeout cleanup",
  { skip: process.platform === "win32" },
  async () => {
    for (const ownerExits of [true, false]) {
      const dir = fixtureDirectory();
      const file = join(dir, "owner-lifetime.test.ts");
      const childPidFile = join(dir, "descendant.pid");
      const peer = await selfReleasingChild();
      try {
        writeFileSync(
          file,
          testSource(
            `it("owns a contained descendant", async () => { const child = spawn(process.execPath, ["-e", ${JSON.stringify(peer.program)}], { stdio: "ignore" }); child.unref(); writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid)); ${ownerExits ? "" : "await new Promise(() => {});"} });`,
          ),
        );
        const result = await runHelper([
          "--files",
          file,
          "--deadline-ms",
          ownerExits ? "20000" : "3500",
          ...preparedExternalArgs(),
        ]);
        assert.equal(result.timedOut, false, result.stderr);
        assert.notEqual(result.code, 0);
        const descendant = Number(readFileSync(childPidFile, "utf8"));
        if (ownerExits) {
          assert.match(
            result.stderr,
            /identity unavailable after owner exit; no signal sent\/incomplete/u,
          );
          assert.equal(isAlive(descendant), true, "stale process-group identity was signaled");
        } else {
          assert.match(
            result.stderr,
            /timed out.*cleanup=process group\/group-and-observed-descendants-stopped/u,
          );
          assert.equal(isAlive(descendant), false, "live-owner contained child survived cleanup");
        }
      } finally {
        await peer.cleanup(existsSync(childPidFile));
        rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);

void test("root setup cleans lazy harness consumers", async (t) => {
  const rootDir = fixtureDirectory();
  const registry = join(ROOT, "tests/helpers/harness-cleanup.ts");
  try {
    const file = join(rootDir, "cleanup-registry.test.ts");
    const first = join(rootDir, "first-owned-home");
    const last = join(rootDir, "last-owned-home");
    const marker = join(rootDir, "cleanup.marker");
    const stateReceipt = join(rootDir, "state-root.txt");
    writeFileSync(
      file,
      testSource(
        `it("leaves owned harness roots for shared cleanup", () => {
          const supplied = process.env["SYPI_TEST_STATE_DIR"];
          if (supplied !== join(process.env["SYPI_SELECTED_TEMP"], "state")) throw new Error("root setup replaced supervisor state");
          mkdirSync(supplied, { recursive: true }); writeFileSync(${JSON.stringify(stateReceipt)}, supplied);
          for (const home of [${JSON.stringify(first)}, ${JSON.stringify(last)}]) {
            mkdirSync(home);
            activeHarnesses.push({ home, cleanup() { appendFileSync(${JSON.stringify(marker)}, home + "\\n"); rmSync(home, { recursive: true, force: true }); } });
          }
        });
        it("observes cleanup before the next consumer", () => {
          if (existsSync(${JSON.stringify(first)}) || existsSync(${JSON.stringify(last)}) || activeHarnesses.length !== 0) throw new Error("harness roots survived shared cleanup");
          if (readFileSync(${JSON.stringify(marker)}, "utf8") !== ${JSON.stringify(`${last}\n${first}\n`)}) throw new Error("harness cleanup was not newest first");
        });`,
        `import { appendFileSync, existsSync, mkdirSync, rmSync } from "node:fs"; import { join } from "node:path"; import { activeHarnesses } from ${JSON.stringify(registry)};`,
      ),
    );
    const result = await runHelper([
      "--files",
      file,
      "--deadline-ms",
      "20000",
      ...preparedExternalArgs(),
    ]);
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(last), false);
    assert.equal(
      existsSync(readFileSync(stateReceipt, "utf8")),
      false,
      "supervisor state survived teardown",
    );
    const receiptLine = result.stdout
      .split("\n")
      .find((line) => line.startsWith("selected-test: input-closure "));
    assert.ok(receiptLine?.includes(registry), result.stdout);
    assert.ok(receiptLine?.includes(join(ROOT, "tests/helpers/harness.setup.ts")), result.stdout);
    t.diagnostic(receiptLine);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

void test("selected runner preserves supervisor state and cleans harness roots on success and failure", async (t) => {
  const fixtureDir = fixtureDirectory();
  const callerRoot = mkdtempSync(join(tmpdir(), "sypi-supervisor-caller-"));
  const callerState = join(callerRoot, "caller-state");
  const callerBytes = Buffer.from([0, 1, 127, 128, 255]);
  const callerStateDir = process.env["SYPI_TEST_STATE_DIR"];
  const cleanupRegistry = join(ROOT, "tests/helpers/harness-cleanup.ts");
  const caseName = "records supervisor and harness roots";
  writeFileSync(callerState, callerBytes);

  const fixtureSource = (receipt, shouldFail) => `
    import assert from "node:assert/strict";
    import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
    import { tmpdir } from "node:os";
    import { join } from "node:path";
    import { it } from "vitest";
    import { activeHarnesses } from ${JSON.stringify(cleanupRegistry)};

    it(${JSON.stringify(caseName)}, () => {
      const supervisorRoot = process.env["SYPI_TEST_STATE_DIR"];
      const expectedRoot = join(process.env["SYPI_SELECTED_TEMP"], "state");
      assert.ok(supervisorRoot);
      mkdirSync(supervisorRoot, { recursive: true });
      const ownedState = join(supervisorRoot, "owner-state");
      writeFileSync(ownedState, "supervisor-owned");

      const harnessRoot = mkdtempSync(join(tmpdir(), "sypi-test-"));
      writeFileSync(join(harnessRoot, "harness-state"), "harness-owned");
      activeHarnesses.push({
        home: harnessRoot,
        cleanup() {
          rmSync(harnessRoot, { recursive: true, force: true });
          process.env["SYPI_TEST_STATE_DIR"] = supervisorRoot;
          writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
            supervisorRoot,
            expectedRoot,
            harnessRoot,
            supervisorStatePreserved: existsSync(ownedState) && readFileSync(ownedState, "utf8") === "supervisor-owned",
            supervisorEnvRestored: process.env["SYPI_TEST_STATE_DIR"] === supervisorRoot,
            harnessRootRemoved: !existsSync(harnessRoot),
          }));
        },
      });
      process.env["SYPI_TEST_STATE_DIR"] = harnessRoot;

      assert.equal(supervisorRoot, expectedRoot, "root setup replaced supervisor state");
      assert.equal(process.env["SYPI_TEST_STATE_DIR"], harnessRoot);
      ${shouldFail ? 'throw new Error("intentional selected test failure");' : ""}
    });
  `;

  try {
    for (const mode of ["success", "failure"]) {
      const receipt = join(fixtureDir, `${mode}.json`);
      const file = join(fixtureDir, `${mode}.test.ts`);
      writeFileSync(file, fixtureSource(receipt, mode === "failure"));
      const result = await runHelper(
        ["--files", file, "--case", caseName, "--deadline-ms", "20000", ...preparedExternalArgs()],
        { env: { SYPI_TEST_STATE_DIR: callerRoot } },
      );
      if (result.timedOut) t.diagnostic(`${mode}: ${result.stdout}\n${result.stderr}`);
      assert.equal(result.timedOut, false, `${mode}: ${result.stderr}`);
      if (mode === "success") {
        assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
      } else {
        assert.notEqual(result.code, 0, "intentional failure control unexpectedly passed");
        assert.ok(result.stdout.includes("intentional selected test failure"), result.stdout);
      }

      const observed = JSON.parse(readFileSync(receipt, "utf8"));
      assert.equal(observed.supervisorRoot, observed.expectedRoot);
      assert.equal(observed.supervisorStatePreserved, true);
      assert.equal(observed.supervisorEnvRestored, true);
      assert.equal(observed.harnessRootRemoved, true);
      assert.equal(existsSync(observed.supervisorRoot), false, `${mode}: supervisor root leaked`);
      assert.equal(existsSync(observed.harnessRoot), false, `${mode}: harness root leaked`);
      assert.deepEqual(readFileSync(callerState), callerBytes, `${mode}: caller state changed`);
      assert.equal(process.env["SYPI_TEST_STATE_DIR"], callerStateDir);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
    rmSync(callerRoot, { recursive: true, force: true });
  }
});

void test("selected runner supplies a canonical short private temp root and removes it on success and failure", async () => {
  const root = await s00Fixture();
  const callerTemp = mkdtempSync(join(realpathSync(tmpdir()), "sypi-caller-"));
  const longTemp = join(callerTemp, "long-".repeat(20));
  const alias = join(callerTemp, "alias");
  try {
    await mkdir(longTemp);
    symlinkSync(longTemp, alias, "dir");
    writeFileSync(join(longTemp, "preserved"), "caller-owned");
    const file = "tests/unit/protocol/temp.test.ts";
    for (const shouldFail of [false, true]) {
      const receipt = join(root, "temp.json");
      writeFileSync(
        join(root, file),
        `import assert from "node:assert/strict";
         import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
         import { createServer } from "node:net";
         import { tmpdir } from "node:os";
         import { join } from "node:path";
         import { it } from "vitest";
         it("uses private canonical temporary storage", async () => {
           const path = tmpdir();
           const supervisor = process.env["SYPI_SELECTED_TEMP"];
           writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ path, supervisor }));
           assert.equal(path, join(supervisor, "tmp"));
           assert.ok(Buffer.byteLength(path) <= 40, "child temp exceeds socket path budget");
           // Fixed-name child scratch files must not overwrite supervisor receipts.
           for (const name of ["vitest.json", "inputs.jsonl", "external-inputs.json"])
             writeFileSync(join(path, name), "child-owned scratch");
           mkdirSync(join(path, "leftover"));
           writeFileSync(join(path, "leftover", "data"), "remove on either outcome");
           assert.equal(path, realpathSync(path));
           assert.equal(process.env.TMP, path);
           assert.equal(process.env.TEMP, path);
           assert.equal(statSync(path).mode & 0o777, 0o700);
           const socketPath = join(path, "fixture-home-XXXXXX", "service.sock");
           assert.ok(Buffer.byteLength(socketPath) < 104);
           const socket = createServer();
           await new Promise((resolve, reject) => {
             socket.once("error", reject);
             socket.listen(join(path, "service.sock"), resolve);
           });
           await new Promise((resolve, reject) => socket.close((error) => error ? reject(error) : resolve()));
           ${shouldFail ? 'throw new Error("intentional temp failure");' : ""}
         });`,
      );
      const result = await runHelper(["--files", file, "--deadline-ms", "20000"], {
        helper: join(root, "scripts/test.mjs"),
        cwd: root,
        env: { TMPDIR: alias, TMP: alias, TEMP: alias },
      });
      assert.equal(result.timedOut, false, result.stderr);
      if (shouldFail) {
        assert.notEqual(result.code, 0);
        assert.match(result.stdout, /intentional temp failure/u);
      } else {
        assert.equal(result.code, 0, result.stdout + result.stderr);
      }
      const observed = JSON.parse(readFileSync(receipt, "utf8"));
      assert.equal(existsSync(observed.path), false, "child temp root leaked");
      assert.equal(existsSync(observed.supervisor), false, "supervisor temp root leaked");
      const line = result.stdout
        .split("\n")
        .find((value) => value.startsWith("selected-test: temp-root "));
      assert.ok(line, result.stdout);
      assert.deepEqual(JSON.parse(line.slice("selected-test: temp-root ".length)), {
        path: observed.supervisor,
        removed: true,
      });
      assert.equal(readFileSync(join(longTemp, "preserved"), "utf8"), "caller-owned");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(callerTemp, { recursive: true, force: true });
  }
});

void test("selected runner reports temp setup and teardown failures without hiding primary errors", async () => {
  const root = await s00Fixture();
  const callerTemp = mkdtempSync(join(realpathSync(tmpdir()), "sypi-errors-"));
  const longTemp = join(callerTemp, "long-".repeat(20));
  const leakedRoots = [];
  try {
    await mkdir(longTemp);
    const helper = join(root, "scripts/test.mjs");
    const file = "tests/unit/protocol/temp-errors.test.ts";
    const preload = join(root, "fault.mjs");
    const receipt = join(root, "cleanup-root.txt");
    for (const mode of [
      "fallback-resolve",
      "fallback-create",
      "cleanup-success",
      "cleanup-failure",
    ]) {
      writeFileSync(
        join(root, file),
        testSource(
          `it("temp error control", () => { ${mode === "cleanup-failure" ? 'throw new Error("intentional primary failure");' : ""} });`,
        ),
      );
      writeFileSync(
        preload,
        `
        import fs from "node:fs";
        import { syncBuiltinESMExports } from "node:module";
        if (process.argv[1] === ${JSON.stringify(helper)}) {
          const mode = ${JSON.stringify(mode)};
          const originalRealpath = fs.realpathSync;
          const originalMkdtemp = fs.mkdtempSync;
          const originalRm = fs.rmSync;
          if (mode === "fallback-resolve") fs.realpathSync = (path, ...args) => {
            if (path === "/tmp") throw Object.assign(new Error("injected ENOENT"), { code: "ENOENT" });
            return originalRealpath(path, ...args);
          };
          if (mode === "fallback-create") fs.mkdtempSync = (path, ...args) => {
            if (path.includes("sypi-t-")) throw Object.assign(new Error("injected EROFS"), { code: "EROFS" });
            return originalMkdtemp(path, ...args);
          };
          if (mode.startsWith("cleanup-")) fs.rmSync = (path, ...args) => {
            if (path.includes("sypi-t-")) {
              fs.writeFileSync(${JSON.stringify(receipt)}, path);
              throw Object.assign(new Error("injected EACCES"), { code: "EACCES" });
            }
            return originalRm(path, ...args);
          };
          syncBuiltinESMExports();
        }
      `,
      );
      const result = await runHelper(["--files", file, "--deadline-ms", "20000"], {
        helper,
        cwd: root,
        env: { TMPDIR: longTemp, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` },
      });
      if (existsSync(receipt)) {
        leakedRoots.push(readFileSync(receipt, "utf8"));
        rmSync(receipt);
      }
      assert.equal(result.timedOut, false, result.stderr);
      assert.notEqual(result.code, 0, result.stdout + result.stderr);
      if (mode.startsWith("fallback-")) {
        assert.match(result.stderr, /cannot create private temporary storage at .*tmp/u);
        assert.match(
          result.stderr,
          /40-byte socket constraint.*writable canonical short TMPDIR or writable \/tmp/u,
        );
        assert.match(
          result.stderr,
          mode === "fallback-resolve" ? /injected ENOENT/u : /injected EROFS/u,
        );
      } else {
        assert.match(result.stderr, /teardown failed: cannot remove temp root .*injected EACCES/u);
        if (mode === "cleanup-failure") {
          assert.match(result.stdout, /intentional primary failure/u);
          assert.match(
            result.stderr,
            /selected file contains failed, skipped, or todo cases: temp error control \(failed\)/u,
          );
        } else {
          assert.match(result.stdout, /selected-test: passed /u);
        }
      }
    }
  } finally {
    for (const path of leakedRoots) rmSync(path, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
    rmSync(callerTemp, { recursive: true, force: true });
  }
});

void test("ordinary root setup isolates state and removes only its owned root", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "ordinary-setup.test.ts");
  const suppliedRoot = join(dir, "caller-state");
  try {
    await mkdir(suppliedRoot);
    writeFileSync(join(suppliedRoot, "preserved"), "caller state");
    // test-lint-allow vacuous-universal: iterates a fixed three-entry literal.
    for (const [index, supplied] of [suppliedRoot, "", " "].entries()) {
      const receipt = join(dir, `owned-root-${index}.txt`);
      writeFileSync(
        file,
        `import assert from "node:assert/strict";
         import { existsSync, mkdirSync, writeFileSync } from "node:fs";
         import { join } from "node:path";
         import { it } from "vitest";
         const stateDir = process.env["SYPI_TEST_STATE_DIR"];
         if (!stateDir || stateDir === ${JSON.stringify(supplied)}) throw new Error("ordinary setup reused caller state");
         mkdirSync(stateDir, { recursive: true });
         writeFileSync(join(stateDir, "owned"), "worker state");
         writeFileSync(${JSON.stringify(receipt)}, stateDir);
         it("uses an isolated ordinary test state root", () => assert.ok(existsSync(join(stateDir, "owned"))));`,
      );
      const env = {
        ...process.env,
        HOME: join(dir, "home"),
        TMPDIR: join(dir, "tmp"),
        SYPI_TEST_STATE_DIR: supplied,
        SYPI_OFFLINE: "1",
        SYPI_CREDENTIAL_STORE: "file",
      };
      for (const key of Object.keys(env)) {
        if (key.startsWith("SYPI_SELECTED_")) Reflect.deleteProperty(env, key);
      }
      await mkdir(env.HOME, { recursive: true });
      await mkdir(env.TMPDIR, { recursive: true });
      const result = spawnSync(
        process.execPath,
        [
          join(ROOT, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          join(ROOT, "vitest.config.ts"),
          file,
          "--no-file-parallelism",
          "--maxWorkers=1",
        ],
        { cwd: ROOT, env, encoding: "utf8", timeout: 20_000, maxBuffer: 1_000_000 },
      );
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.equal(
        existsSync(readFileSync(receipt, "utf8")),
        false,
        "ordinary test root survived teardown",
      );
      assert.deepEqual(readFileSync(join(suppliedRoot, "preserved"), "utf8"), "caller state");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test(
  "Git reconciliation shares the selected runner deadline",
  { timeout: 35_000 },
  async (t) => {
    const root = await s00Fixture();
    const bin = join(root, "bin");
    const selected = join(root, "tests/unit/protocol/deadline.test.ts");
    const marker = join(root, "executed.marker");
    const entered = join(root, "git-entered");
    const release = join(root, "git-release");
    const completed = join(root, "git-completed");
    const realGitStarted = join(root, "real-git-started");
    const realGitResult = join(root, "real-git-result");
    let socketRoot;
    let connection;
    let releaseTimer;
    let enteredReceivedMs;
    let timerScheduledMs;
    let handshakeError;
    const server = createServer((socket) => {
      connection = socket;
      let message = "";
      let timer;
      socket.setEncoding("utf8");
      socket.on("error", (error) => {
        handshakeError = String(error.code ?? "socket error").slice(0, 32);
        socket.destroy();
      });
      socket.once("close", () => {
        clearTimeout(timer);
        if (releaseTimer === timer) releaseTimer = undefined;
        if (connection === socket) connection = undefined;
      });
      socket.on("data", (chunk) => {
        message += String(chunk);
        if (!"entered\n".startsWith(message)) {
          handshakeError = "invalid entered message";
          socket.destroy();
          return;
        }
        if (message !== "entered\n" || timer) return;
        enteredReceivedMs = Date.now();
        timerScheduledMs = Date.now();
        timer = setTimeout(() => {
          writeFileSync(release, String(Date.now()));
          socket.end("release\n");
        }, 1200);
        releaseTimer = timer;
      });
    });
    const reportBarrier = (mode) => {
      const barrier = existsSync(completed) ? JSON.parse(readFileSync(completed, "utf8")) : null;
      t.diagnostic(
        JSON.stringify({
          mode,
          enteredMs: existsSync(entered) ? Number(readFileSync(entered, "utf8")) : null,
          enteredReceivedMs: enteredReceivedMs ?? null,
          timerScheduledMs: timerScheduledMs ?? null,
          releaseSentMs: existsSync(release) ? Number(readFileSync(release, "utf8")) : null,
          releaseReceivedMs: barrier?.releaseReceivedMs ?? null,
          latencyMs: barrier?.latencyMs ?? null,
          handshakeError: handshakeError ?? null,
          realGitStarted: existsSync(realGitStarted)
            ? readFileSync(realGitStarted, "utf8").slice(0, 32)
            : null,
          realGitResult: existsSync(realGitResult)
            ? readFileSync(realGitResult, "utf8").slice(0, 256)
            : null,
        }),
      );
    };
    try {
      socketRoot = mkdtempSync("/tmp/sypi-git-");
      const socketPath = join(socketRoot, "barrier.sock");
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
      });
      await mkdir(bin);
      writeFileSync(
        selected,
        testSource(
          `it("selected effect", () => { writeFileSync(${JSON.stringify(marker)}, "ran"); });`,
        ),
      );
      const wrapper = join(bin, "git");
      writeFileSync(
        wrapper,
        `#!${process.execPath}
import { existsSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";
const entered = ${JSON.stringify(entered)};
const operation = process.argv[4] === "check-attr" ? "attributes"
  : process.argv[4] === "ls-files" ? "tracked-inputs"
  : process.argv.includes("--cached") ? "staged-inputs" : "worktree-inputs";
function run() {
  const started = performance.now();
  writeFileSync(${JSON.stringify(realGitStarted)}, operation);
  writeFileSync(${JSON.stringify(realGitResult)}, "pending");
  const result = spawnSync("git", process.argv.slice(2), {
    env: { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} },
    stdio: "inherit",
    timeout: 20000,
  });
  writeFileSync(${JSON.stringify(realGitResult)}, JSON.stringify({
    operation,
    status: result.status,
    signal: result.signal?.slice(0, 32) ?? null,
    error: String(result.error?.code ?? "").slice(0, 32),
    elapsedMs: Math.round(performance.now() - started),
  }));
  process.exitCode = result.status ?? 1;
}
if (existsSync(entered)) run();
else {
  const started = performance.now();
  const socket = createConnection(${JSON.stringify(socketPath)});
  let message = "";
  let released = false;
  socket.setEncoding("utf8");
  socket.on("error", () => { released = false; process.exitCode = 1; });
  socket.once("connect", () => {
    writeFileSync(entered, String(Date.now()));
    socket.write("entered\\n");
  });
  socket.on("data", (chunk) => {
    message += chunk;
    if (!"release\\n".startsWith(message)) { released = false; socket.destroy(); return; }
    if (message !== "release\\n" || released) return;
    released = true;
    writeFileSync(${JSON.stringify(completed)}, JSON.stringify({
      latencyMs: performance.now() - started,
      releaseReceivedMs: Date.now(),
    }));
    socket.end();
  });
  socket.once("close", () => {
    if (released) run();
    else process.exitCode = 1;
  });
}
`,
      );
      await chmod(wrapper, 0o755);
      const options = {
        helper: join(root, "scripts/test.mjs"),
        cwd: root,
        timeoutMs: 25_000,
        env: { PATH: `${bin}${delimiter}${process.env.PATH}` },
      };
      const permitted = await runHelper(
        ["--files", selected, "--case", "selected effect", "--deadline-ms", "20000"],
        options,
      );
      reportBarrier("permitted");
      assert.equal(permitted.timedOut, false, permitted.stderr);
      assert.equal(permitted.code, 0, `${permitted.stdout}\n${permitted.stderr}`);
      assert.ok(JSON.parse(readFileSync(completed, "utf8")).latencyMs > 1000);
      assert.equal(readFileSync(marker, "utf8"), "ran");
      for (const path of [entered, release, completed, marker, realGitStarted, realGitResult])
        rmSync(path);
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
      enteredReceivedMs = undefined;
      timerScheduledMs = undefined;
      handshakeError = undefined;
      const refused = await runHelper(
        ["--files", selected, "--case", "selected effect", "--deadline-ms", "1000"],
        options,
      );
      reportBarrier("refused");
      assert.equal(refused.timedOut, false, refused.stderr);
      assert.equal(existsSync(entered), true, "refusal never entered the controlled Git barrier");
      assert.notEqual(refused.code, 0);
      assert.match(
        refused.stderr,
        /candidate reconciliation (?:unavailable|deadline exhausted): attributes/u,
      );
      assert.equal(existsSync(marker), false, "deadline refusal ran the selected effect");
      assert.equal(existsSync(completed), false, "expired Git barrier was released");
    } finally {
      clearTimeout(releaseTimer);
      connection?.destroy();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
      rmSync(root, { recursive: true, force: true });
      if (socketRoot) rmSync(socketRoot, { recursive: true, force: true });
    }
  },
);

void test("refuses an index/worktree split without running the staged selection", async () => {
  const dir = fixtureDirectory();
  const selected = join(dir, "staged.test.ts");
  const marker = join(dir, "unexpected.marker");
  const alternateIndex = join(dir, "git.index");
  try {
    writeFileSync(
      selected,
      testSource(`it("must not run", () => { writeFileSync(${JSON.stringify(marker)}, "ran"); });`),
    );
    git(["read-tree", "HEAD"], { GIT_INDEX_FILE: alternateIndex });
    git(["add", "--", relative(ROOT, selected)], { GIT_INDEX_FILE: alternateIndex });
    writeFileSync(
      selected,
      testSource(
        `it("staged differs", () => { writeFileSync(${JSON.stringify(marker)}, "ran"); });`,
      ),
    );
    const result = await runHelper(["--files", selected], {
      env: { GIT_INDEX_FILE: alternateIndex },
    });
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /staged candidate differs from worktree input/u);
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

function signalOwnedGroup(groupId) {
  try {
    process.kill(-groupId, "SIGKILL");
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

async function waitForProcessGroupExit(groupId, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (isAlive(-groupId)) {
    const remaining = deadline - performance.now();
    assert.ok(remaining > 0, `owned process group ${groupId} did not self-release`);
    await delay(Math.min(25, remaining));
  }
}

void test(
  "reports signal refusal without releasing runner ownership",
  { skip: process.platform === "win32", timeout: 60_000 },
  async (t) => {
    const dir = fixtureDirectory();
    t.after(() => {
      rmSync(dir, { recursive: true, force: true });
      assert.equal(existsSync(dir), false, "refusal fixture survived failure cleanup");
    });
    const file = join(dir, "signal-refusal.test.ts");
    const childPidFile = join(dir, "descendant.pid");
    const refusalFile = join(dir, "refusal.json");
    const censusFile = join(dir, "census.json");
    const preload = join(dir, "refuse-signal.mjs");
    const syntheticEscapedPid = 999_999_991;
    const syntheticEscapedPgid = 999_999_992;
    const sourceFor = (peer, peerPidFile, reached, settle) =>
      testSource(
        `it("awaits its owned child", { timeout: 60000 }, async () => { const child = spawn(process.execPath, ["-e", ${JSON.stringify(peer.program)}], { stdio: "ignore" }); writeFileSync(${JSON.stringify(peerPidFile)}, String(child.pid)); ${reached.report} await ${settle}; });`,
        `import { connect } from "node:net";`,
      );

    let refusedPeer;
    const refusedReached = await bodyReached();
    t.after(refusedReached.close);
    let refusedGroup;
    let refusedPeerCleaned = false;
    let refusalBodyError;
    try {
      refusedPeer = await selfReleasingChild();
      // The refused runner never settles on its own: the report must precede any owner release.
      writeFileSync(
        file,
        sourceFor(refusedPeer, childPidFile, refusedReached, "new Promise(() => {})"),
      );
      writeFileSync(
        preload,
        `import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
if (resolve(process.argv[1] ?? "") === ${JSON.stringify(HELPER)}) {
  const originalKill = process.kill;
  const originalSpawn = childProcess.spawn;
  const originalSpawnSync = childProcess.spawnSync;
  const attempts = [];
  const censusObservations = [];
  let ownedRunnerPid;
  let censusCount = 0;
  childProcess.spawn = function (...args) {
    const child = originalSpawn.apply(this, args);
    if (args[0] === process.execPath) ownedRunnerPid = child.pid;
    return child;
  };
  childProcess.spawnSync = function (command, args, options) {
    const result = originalSpawnSync.call(this, command, args, options);
    if (command === (process.platform === "darwin" ? "/bin/ps" : "/usr/bin/ps") && args[0] === "-A" && args[1] === "-o") {
      censusCount++;
      const injected = censusCount === 1 && Number.isSafeInteger(ownedRunnerPid);
      censusObservations.push({ call: censusCount, injectedEscapedPid: injected ? ${syntheticEscapedPid} : null });
      writeFileSync(${JSON.stringify(censusFile)}, JSON.stringify(censusObservations));
      if (injected && result.status === 0 && typeof result.stdout === "string") {
        return { ...result, stdout: result.stdout + ${JSON.stringify(`${syntheticEscapedPid} `)} + ownedRunnerPid + ${JSON.stringify(` ${syntheticEscapedPgid}\n`)} };
      }
    }
    return result;
  };
  process.kill = function (target, signal) {
    if (signal !== 0) {
      attempts.push({ target, signal });
      writeFileSync(${JSON.stringify(refusalFile)}, JSON.stringify(attempts));
      if (target === -ownedRunnerPid && signal === "SIGTERM") return;
      if (target === -ownedRunnerPid && signal === "SIGKILL") {
        throw Object.assign(new Error("controlled signal refusal"), { code: "EPERM" });
      }
      throw Object.assign(new Error("unexpected signal target"), { code: "EPERM" });
    }
    return originalKill.call(process, target, signal);
  };
  syncBuiltinESMExports();
}
`,
      );
      const nodeOptions = [process.env.NODE_OPTIONS, `--import=${pathToFileURL(preload).href}`]
        .filter(Boolean)
        .join(" ");
      const refused = await runHelper(
        ["--files", file, "--deadline-ms", "20000", ...preparedExternalArgs()],
        {
          env: { NODE_OPTIONS: nodeOptions },
          timeoutMs: 25_000,
          interruptWhen: ownedChildRunning(refusedPeer, refusedReached),
          onCleanupRefusal(line) {
            const evidence = JSON.parse(line.slice("selected-test: cleanup-refusal ".length));
            const groupId = Number(evidence.ownedPgid);
            const groupIdValid = Number.isSafeInteger(groupId) && groupId > 0;
            const groupLive = groupIdValid ? isAlive(-groupId) : null;
            const observedAt = performance.now();
            // The retained runner holds the helper open; release it once the receipt names it.
            const attempts = JSON.parse(readFileSync(refusalFile, "utf8"));
            if (groupLive && attempts[0]?.target === -groupId) signalOwnedGroup(groupId);
            return { evidence, groupId, groupIdValid, groupLive, observedAt };
          },
        },
      );
      recordNestedResult(dir, refused);
      assert.equal(refused.timedOut, false, refused.stderr);
      assert.notEqual(refused.code, 0, `${refused.stdout}\n${refused.stderr}`);
      assert.match(refused.stderr, /unsupported process escape observed/u);
      assert.match(refused.stderr, /timeout=no/u);
      assert.match(refused.stderr, /cleanup=process-group signal refused\/unknown\/incomplete/u);
      // The group is released only after the report, so natural close proves the report came first.
      assert.match(
        refused.stderr,
        /stdio=naturally-closed/u,
        "refusal was reported only after the runner was abandoned",
      );
      assert.ok(refused.stderr.includes(`pids=${syntheticEscapedPid}`), refused.stderr);
      assert.doesNotMatch(refused.stdout, /selected-test: passed /u);

      assert.equal(refused.cleanupRefusalObserverError, undefined, refused.stderr);
      const refusalObservation = refused.cleanupRefusalObservation;
      assert.ok(refusalObservation, "cleanup refusal was not observed before helper close");
      const evidence = refusalObservation.evidence;
      const attempts = JSON.parse(readFileSync(refusalFile, "utf8"));
      if (
        Array.isArray(attempts) &&
        attempts.length === 2 &&
        attempts[0].signal === "SIGTERM" &&
        attempts[1].signal === "SIGKILL" &&
        attempts[0].target === attempts[1].target &&
        Number.isSafeInteger(attempts[0]?.target) &&
        attempts[0].target < 0
      )
        refusedGroup = -attempts[0].target;
      const descendantPid = Number(readFileSync(childPidFile, "utf8"));
      assert.equal(evidence.status, "unknown");
      assert.equal(evidence.code, "EPERM");
      assert.equal(evidence.signal, "SIGKILL");
      assert.equal(evidence.target, attempts[1]?.target);
      assert.deepEqual(attempts, [
        { target: evidence.target, signal: "SIGTERM" },
        { target: evidence.target, signal: "SIGKILL" },
      ]);
      assert.deepEqual(JSON.parse(readFileSync(censusFile, "utf8")), [
        { call: 1, injectedEscapedPid: syntheticEscapedPid },
        { call: 2, injectedEscapedPid: null },
      ]);
      assert.equal(evidence.launchPid, -evidence.target);
      assert.equal(evidence.ownedPgid, evidence.launchPid);
      assert.deepEqual(evidence.owner, {
        pid: evidence.launchPid,
        observedLiveBeforeAttempt: true,
      });
      assert.equal(evidence.censusComplete, true);
      assert.equal(evidence.censusFreshness, "before-SIGKILL");
      assert.ok(evidence.lastVerifiedCensus);
      assert.ok(
        evidence.lastVerifiedCensus.processes.some(
          ({ pid, pgid }) => pid === descendantPid && pgid === evidence.ownedPgid,
        ),
        JSON.stringify(evidence.lastVerifiedCensus),
      );
      assert.equal(
        evidence.lastVerifiedCensus.processes.some(({ pid }) => pid === syntheticEscapedPid),
        false,
      );
      const refusedGroupId = Number(refusedGroup);
      assert.ok(
        Number.isSafeInteger(refusedGroupId) && refusedGroupId > 0,
        "refusal PGID is unknown",
      );
      assert.equal(refusalObservation.groupIdValid, true);
      assert.equal(refusalObservation.groupId, refusedGroupId);
      assert.equal(
        refusalObservation.groupLive,
        true,
        "runner group was not live at refusal report",
      );

      signalOwnedGroup(refusedGroupId);
      await waitForProcessGroupExit(refusedGroupId, 3_000);
      await refusedPeer.cleanup(true);
      refusedPeerCleaned = true;
      assert.equal(evidence.status, "unknown", "later self-release upgraded refusal evidence");
    } catch (error) {
      refusalBodyError = error;
    }

    const refusalCleanupErrors = [];
    try {
      const attempts = JSON.parse(readFileSync(refusalFile, "utf8"));
      if (!Array.isArray(attempts)) throw new Error("refusal attempt receipt is not an array");
      const target = attempts[0]?.target;
      if (attempts.length === 0 || !Number.isSafeInteger(target) || target >= 0)
        throw new Error("refusal attempt receipt has no valid negative process-group target");
      const receiptGroup = -target;
      if (refusedGroup !== undefined && refusedGroup !== receiptGroup)
        throw new Error("reported group differs from the test-owned refusal target");
      refusedGroup = receiptGroup;
      if (
        attempts.length !== 2 ||
        attempts[0].signal !== "SIGTERM" ||
        attempts[1].signal !== "SIGKILL" ||
        attempts[0].target !== target ||
        attempts[1].target !== target
      )
        throw new Error("refusal receipt contains an unexpected signal attempt");
      signalOwnedGroup(receiptGroup);
    } catch (error) {
      refusalCleanupErrors.push(
        new Error(`refusal identity unavailable or inconsistent: ${String(error)}`),
      );
    }
    try {
      if (refusedPeer && !refusedPeerCleaned) {
        await refusedPeer.cleanup(existsSync(childPidFile));
        refusedPeerCleaned = true;
      }
    } catch (error) {
      refusalCleanupErrors.push(new Error(`self-releasing child cleanup failed: ${String(error)}`));
    }
    const cleanupGroupId = Number(refusedGroup);
    if (Number.isSafeInteger(cleanupGroupId) && cleanupGroupId > 0) {
      try {
        await waitForProcessGroupExit(cleanupGroupId, 3_000);
      } catch (error) {
        refusalCleanupErrors.push(
          new Error(`owned process group did not retire: ${String(error)}`),
        );
      }
    } else {
      refusalCleanupErrors.push(new Error("owned process-group identity remains unknown"));
    }
    if (refusalCleanupErrors.length > 0) {
      const cleanupError = new AggregateError(
        refusalCleanupErrors,
        "refusal process cleanup incomplete",
      );
      if (refusalBodyError) {
        throw new AggregateError(
          [refusalBodyError, cleanupError],
          "refusal body and cleanup failed",
        );
      }
      throw cleanupError;
    }
    if (refusalBodyError) throw refusalBodyError;

    const controlDir = fixtureDirectory();
    t.after(() => {
      rmSync(controlDir, { recursive: true, force: true });
      assert.equal(existsSync(controlDir), false, "control fixture survived failure cleanup");
    });
    const controlFile = join(controlDir, "owned-control.test.ts");
    const controlChildPidFile = join(controlDir, "descendant.pid");
    let controlPeer;
    const controlReached = await bodyReached();
    t.after(controlReached.close);
    let controlPeerCleaned = false;
    let controlBodyError;
    try {
      controlPeer = await selfReleasingChild({ exitsAlone: false });
      writeFileSync(
        controlFile,
        sourceFor(
          controlPeer,
          controlChildPidFile,
          controlReached,
          `new Promise((resolve) => child.once("close", resolve))`,
        ),
      );
      const control = await runHelper(
        ["--files", controlFile, "--deadline-ms", "20000", ...preparedExternalArgs()],
        { timeoutMs: 25_000, interruptWhen: ownedChildRunning(controlPeer, controlReached) },
      );
      recordNestedResult(controlDir, control);
      assert.equal(control.timedOut, false, control.stderr);
      assert.notEqual(control.code, 0, `${control.stdout}\n${control.stderr}`);
      assert.match(
        control.stderr,
        /interrupted by SIGTERM; cleanup=process group\/group-and-observed-descendants-stopped/u,
      );
      const descendantPid = Number(readFileSync(controlChildPidFile, "utf8"));
      assert.equal(
        isAlive(descendantPid),
        false,
        "permitted owned-group cleanup left its child alive",
      );
      await controlPeer.cleanup(true);
      controlPeerCleaned = true;
    } catch (error) {
      controlBodyError = error;
    }

    const controlCleanupErrors = [];
    if (existsSync(controlChildPidFile)) {
      try {
        const childPid = Number(readFileSync(controlChildPidFile, "utf8"));
        if (!Number.isSafeInteger(childPid) || childPid <= 0) {
          controlCleanupErrors.push(new Error("owned descendant identity is invalid"));
        } else if (isAlive(childPid)) {
          controlCleanupErrors.push(new Error("owned descendant is still alive"));
          // It never exits on its own.
          process.kill(childPid, "SIGKILL");
        }
      } catch (error) {
        controlCleanupErrors.push(
          new Error(`owned descendant state unavailable: ${String(error)}`),
        );
      }
    }
    try {
      if (controlPeer && !controlPeerCleaned) {
        await controlPeer.cleanup(existsSync(controlChildPidFile));
        controlPeerCleaned = true;
      }
    } catch (error) {
      controlCleanupErrors.push(new Error(`owned child cleanup failed: ${String(error)}`));
    }
    if (controlCleanupErrors.length > 0) {
      const cleanupError = new AggregateError(
        controlCleanupErrors,
        "control process cleanup incomplete",
      );
      if (controlBodyError) {
        throw new AggregateError(
          [controlBodyError, cleanupError],
          "control body and cleanup failed",
        );
      }
      throw cleanupError;
    }
    if (controlBodyError) throw controlBodyError;
  },
);
