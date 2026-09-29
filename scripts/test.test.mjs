import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = join(ROOT, "scripts", "test.mjs");

function runHelper(
  args,
  { env = {}, timeoutMs = 20_000, processScope = true, helper = HELPER, cwd = ROOT } = {},
) {
  return new Promise((resolve, reject) => {
    const scopeArgs = processScope ? ["--process-scope", "group"] : [];
    const child = spawn(process.execPath, [helper, ...scopeArgs, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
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
      resolve({ code, signal, timedOut, stdout, stderr });
    });
  });
}

function fixtureDirectory() {
  return mkdtempSync(join(ROOT, "test", ".selected-supervisor-"));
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
  const root = mkdtempSync(join(tmpdir(), "sypi-s00-lanes-"));
  try {
    for (const path of [
      "scripts",
      "packages/protocol/src",
      "tests/consumer",
      "tests/platform",
      "bench",
    ]) {
      await mkdir(join(root, path), { recursive: true });
    }
    for (const path of [
      "scripts/test.mjs",
      "scripts/test.config.mjs",
      "vitest.base.ts",
      "package.json",
      "package-lock.json",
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
      "vitest.base.ts",
      "package.json",
      "package-lock.json",
    ]);
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

async function selfReleasingChild() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  let socket;
  let exitObserved = false;
  const closed = new Promise((resolve) =>
    server.once("connection", (connection) => {
      socket = connection;
      connection.once("close", () => {
        exitObserved = true;
        resolve();
      });
      connection.resume();
    }),
  );
  return {
    program: `const socket = require("node:net").connect(${address.port}, "127.0.0.1"); socket.on("error", () => process.exit(1)); socket.on("connect", () => setTimeout(() => process.exit(0), 5500));`,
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
  const npmMarker = join(dir, "npm.marker");
  const caseName = "literal [case] + prompt?";
  const profileModule = join(ROOT, "packages/coding-agent/src/core/profile.ts");
  try {
    await mkdir(bin);
    writeFileSync(
      selected,
      testSource(
        `it(${JSON.stringify(caseName)}, async () => { const home = process.env["SYPI_CODING_AGENT_DIR"]; writeProfileDocument(home, "selection", { value: "actual" }); if (readProfileDocument(home, "selection")?.["value"] !== "actual") throw new Error("profile input did not round-trip"); const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" }); const code = await new Promise((resolve) => child.once("close", resolve)); if (code !== 0) throw new Error("group-contained child failed"); writeFileSync(${JSON.stringify(marker)}, "ran"); }); it.todo("unselected todo case");`,
        `import { readProfileDocument, writeProfileDocument } from ${JSON.stringify(profileModule)};`,
      ),
    );
    writeFileSync(
      neighbor,
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(neighboringMarker)}, "ran"); throw new Error("neighbor was imported");`,
    );
    const npm = join(bin, "npm");
    writeFileSync(npm, `#!/bin/sh\nprintf ran > ${JSON.stringify(npmMarker)}\nexit 91\n`);
    await chmod(npm, 0o755);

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
    assert.equal(existsSync(npmMarker), false);
    const closureLine = result.stdout
      .split("\n")
      .find((line) => line.startsWith("selected-test: input-closure "));
    assert.ok(closureLine, result.stdout);
    assert.ok(closureLine.includes(profileModule), closureLine);
    t.diagnostic(closureLine);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("explicit S00 lanes preserve exact selection", async () => {
  const root = await s00Fixture();
  const helper = join(root, "scripts/test.mjs");
  const lanes = ["packages/protocol/src", "tests/consumer", "tests/platform", "bench"];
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
    for (const selected of selections) {
      const result = await runHelper(
        ["--files", selected.file, "--case", selected.name, "--deadline-ms", "20000"],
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
      assert.ok(
        result.stdout.includes(
          `cases=[${JSON.stringify({ name: selected.name, status: "passed" })}]`,
        ),
        result.stdout,
      );
      assert.match(
        result.stdout,
        /selected-test: passed files=.* cases=1 cleanup=.*process-group-only detached-escape=not-certified elapsed=\d+ms input=[a-f0-9]{64}/u,
      );
      const summary = result.stdout.match(/^selected-test: files=.* input=([a-f0-9]{64})$/mu);
      const passed = result.stdout.match(/selected-test: passed .* input=([a-f0-9]{64})/u);
      assert.equal(passed?.[1], summary?.[1], result.stdout);
      const receipt = result.stdout
        .split("\n")
        .find((line) => line.startsWith("selected-test: input-closure "));
      assert.ok(receipt?.includes(join(root, selected.file)), result.stdout);
      assert.match(receipt ?? "", /scope=group external=reviewed-prepared\/0 count=/u);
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

    const missing = await runHelper(["--files", "packages/protocol/src/missing.test.ts"], {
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
      ["--files", "test/does-not-exist*.test.ts"],
      ["--files", "test"],
      ["--files", tmpdir()],
    ];
    for (const args of invalid) {
      const result = await runHelper(args);
      assert.notEqual(result.code, 0, args.join(" "));
      assert.equal(result.timedOut, false, args.join(" "));
    }
    const noScope = await runHelper(["--files", "test/harness.test.ts"], { processScope: false });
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

void test("refuses coding-agent artifact setup", async () => {
  const dir = fixtureDirectory();
  try {
    const alias = join(dir, "safe-name.test.ts");
    symlinkSync(join(ROOT, "packages/coding-agent/test/artifact/cli-mode-smoke.test.ts"), alias);
    for (const file of [
      "packages/coding-agent/test/not-the-artifact-directory-artifact-case.test.ts",
      alias,
    ]) {
      const unadmitted = await runHelper(["--files", file]);
      assert.notEqual(unadmitted.code, 0);
      assert.match(unadmitted.stderr, /artifact setup may invoke npm pack/u);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("shared setup cleans lazy harness consumers in root and coding-agent lanes", async (t) => {
  const rootDir = fixtureDirectory();
  const packageDir = mkdtempSync(join(ROOT, "packages/coding-agent/test/.selected-supervisor-"));
  const registry = join(ROOT, "packages/coding-agent/test/harness-cleanup.ts");
  try {
    for (const dir of [rootDir, packageDir]) {
      const file = join(dir, "cleanup-registry.test.ts");
      const first = join(dir, "first-owned-home");
      const last = join(dir, "last-owned-home");
      const marker = join(dir, "cleanup.marker");
      const agentReceipt = join(dir, "agent-root.txt");
      writeFileSync(
        file,
        testSource(
          `it("leaves owned harness roots for shared cleanup", () => {
          const supplied = process.env["SYPI_CODING_AGENT_DIR"];
          if (supplied !== join(process.env["SYPI_SELECTED_TEMP"], "agent")) throw new Error("package setup replaced supervisor state");
          mkdirSync(supplied, { recursive: true }); writeFileSync(${JSON.stringify(agentReceipt)}, supplied);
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
        ...(dir === packageDir ? preparedExternalArgs() : []),
      ]);
      assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
      assert.equal(existsSync(first), false);
      assert.equal(existsSync(last), false);
      assert.equal(
        existsSync(readFileSync(agentReceipt, "utf8")),
        false,
        "supervisor state survived teardown",
      );
      const receiptLine = result.stdout
        .split("\n")
        .find((line) => line.startsWith("selected-test: input-closure "));
      assert.ok(receiptLine?.includes(registry), result.stdout);
      assert.ok(receiptLine?.includes(join(ROOT, "test/harness.setup.ts")), result.stdout);
      assert.equal(receiptLine?.includes("packages/coding-agent/src/index.ts"), false);
      t.diagnostic(receiptLine);
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
    rmSync(packageDir, { recursive: true, force: true });
  }
});

void test("extensions lane preserves supervisor state and cleans harness roots on success and failure", async (t) => {
  const fixtureDir = mkdtempSync(
    join(ROOT, "packages/extensions/optional/sypi-scheduler", "selected-supervisor-"),
  );
  const callerRoot = mkdtempSync(join(tmpdir(), "sypi-supervisor-caller-"));
  const callerState = join(callerRoot, "caller-state");
  const callerBytes = Buffer.from([0, 1, 127, 128, 255]);
  const callerAgentDir = process.env["SYPI_CODING_AGENT_DIR"];
  const cleanupRegistry = join(ROOT, "packages/coding-agent/test/harness-cleanup.ts");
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
      const supervisorRoot = process.env["SYPI_CODING_AGENT_DIR"];
      const expectedRoot = join(process.env["SYPI_SELECTED_TEMP"], "agent");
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
          process.env["SYPI_CODING_AGENT_DIR"] = supervisorRoot;
          writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({
            supervisorRoot,
            expectedRoot,
            harnessRoot,
            supervisorStatePreserved: existsSync(ownedState) && readFileSync(ownedState, "utf8") === "supervisor-owned",
            supervisorEnvRestored: process.env["SYPI_CODING_AGENT_DIR"] === supervisorRoot,
            harnessRootRemoved: !existsSync(harnessRoot),
          }));
        },
      });
      process.env["SYPI_CODING_AGENT_DIR"] = harnessRoot;

      assert.equal(supervisorRoot, expectedRoot, "extension config replaced supervisor state");
      assert.equal(process.env["SYPI_CODING_AGENT_DIR"], harnessRoot);
      ${shouldFail ? 'throw new Error("intentional extension lane test failure");' : ""}
    });
  `;

  try {
    for (const mode of ["success", "failure"]) {
      const receipt = join(fixtureDir, `${mode}.json`);
      const file = join(fixtureDir, `${mode}.test.ts`);
      writeFileSync(file, fixtureSource(receipt, mode === "failure"));
      const result = await runHelper(
        ["--files", file, "--case", caseName, "--deadline-ms", "20000", ...preparedExternalArgs()],
        { env: { SYPI_CODING_AGENT_DIR: callerRoot } },
      );
      if (result.timedOut) t.diagnostic(`${mode}: ${result.stdout}\n${result.stderr}`);
      assert.equal(result.timedOut, false, `${mode}: ${result.stderr}`);
      if (mode === "success") {
        assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
      } else {
        assert.notEqual(result.code, 0, "intentional failure control unexpectedly passed");
        assert.ok(result.stdout.includes("intentional extension lane test failure"), result.stdout);
      }

      const observed = JSON.parse(readFileSync(receipt, "utf8"));
      assert.equal(observed.supervisorRoot, observed.expectedRoot);
      assert.equal(observed.supervisorStatePreserved, true);
      assert.equal(observed.supervisorEnvRestored, true);
      assert.equal(observed.harnessRootRemoved, true);
      assert.equal(existsSync(observed.supervisorRoot), false, `${mode}: supervisor root leaked`);
      assert.equal(existsSync(observed.harnessRoot), false, `${mode}: harness root leaked`);
      assert.deepEqual(readFileSync(callerState), callerBytes, `${mode}: caller state changed`);
      assert.equal(process.env["SYPI_CODING_AGENT_DIR"], callerAgentDir);
    }

    const ordinaryFile = join(fixtureDir, "ordinary.test.ts");
    const ordinaryHome = join(callerRoot, "home");
    const ordinaryTemp = join(callerRoot, "tmp");
    await mkdir(ordinaryHome);
    await mkdir(ordinaryTemp);
    for (const [index, supplied] of [callerRoot, "", " "].entries()) {
      const receipt = join(fixtureDir, `ordinary-${index}.txt`);
      writeFileSync(
        ordinaryFile,
        `import assert from "node:assert/strict";
         import { mkdirSync, writeFileSync } from "node:fs";
         import { join } from "node:path";
         import { it } from "vitest";
         import { getAgentDir } from ${JSON.stringify(join(ROOT, "packages/coding-agent/src/config.ts"))};
         const agentDir = getAgentDir();
         mkdirSync(agentDir, { recursive: true });
         writeFileSync(join(agentDir, "import-time-seed"), "owned worker data");
         writeFileSync(${JSON.stringify(receipt)}, agentDir);
         it("isolates import-time writes", () => {
           assert.notEqual(agentDir, ${JSON.stringify(callerRoot)});
           assert.notEqual(agentDir, join(${JSON.stringify(ordinaryHome)}, ".sypi"));
         });`,
      );
      const env = {
        ...process.env,
        HOME: ordinaryHome,
        TMPDIR: ordinaryTemp,
        SYPI_CODING_AGENT_DIR: supplied,
        SYPI_OFFLINE: "1",
        SYPI_CREDENTIAL_STORE: "file",
      };
      for (const key of Object.keys(env)) {
        if (key.startsWith("SYPI_SELECTED_")) Reflect.deleteProperty(env, key);
      }
      const result = spawnSync(
        process.execPath,
        [
          join(ROOT, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          join(ROOT, "vitest.optional-packages.config.ts"),
          ordinaryFile,
          "--no-file-parallelism",
          "--maxWorkers=1",
        ],
        { cwd: ROOT, env, encoding: "utf8", timeout: 20_000, maxBuffer: 1_000_000 },
      );
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
      const agentDir = readFileSync(receipt, "utf8");
      assert.equal(existsSync(agentDir), false, "ordinary extension worker root survived");
      assert.equal(existsSync(join(callerRoot, "import-time-seed")), false);
      assert.equal(existsSync(join(ordinaryHome, ".sypi")), false);
      assert.deepEqual(readFileSync(callerState), callerBytes);
      assert.equal(process.env["SYPI_CODING_AGENT_DIR"], callerAgentDir);
    }
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
    rmSync(callerRoot, { recursive: true, force: true });
  }
});

void test("ordinary package setup isolates state and removes only its owned root", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "ordinary-setup.test.ts");
  const suppliedRoot = join(dir, "caller-state");
  const marker = join(dir, "owned-root.txt");
  const setup = join(ROOT, "packages/coding-agent/test/package-harness.setup.ts");
  try {
    await mkdir(suppliedRoot);
    writeFileSync(join(suppliedRoot, "preserved"), "caller state");
    writeFileSync(
      file,
      testSource(
        `const scope = process.env["SYPI_SELECTED_PROCESS_SCOPE"];
       delete process.env["SYPI_SELECTED_PROCESS_SCOPE"];
       process.env["SYPI_CODING_AGENT_DIR"] = ${JSON.stringify(suppliedRoot)};
       await import(${JSON.stringify(setup)});
       process.env["SYPI_SELECTED_PROCESS_SCOPE"] = scope;
       it("uses an isolated ordinary worker state root", () => {
         const home = process.env["SYPI_CODING_AGENT_DIR"];
         if (!home || home === ${JSON.stringify(suppliedRoot)}) throw new Error("ordinary setup reused caller state");
         writeFileSync(${JSON.stringify(marker)}, home);
         writeFileSync(join(home, "owned"), "worker state");
       });`,
        'import { join } from "node:path";',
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
    assert.equal(
      existsSync(readFileSync(marker, "utf8")),
      false,
      "ordinary package state survived teardown",
    );
    assert.equal(readFileSync(join(suppliedRoot, "preserved"), "utf8"), "caller state");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
