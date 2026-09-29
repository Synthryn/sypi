import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { selectedSetupFiles } from "./test.config.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = join(ROOT, "scripts", "test.mjs");

function runHelper(args, { env = {}, timeoutMs = 20_000, processScope = true } = {}) {
  return new Promise((resolve, reject) => {
    const scopeArgs = processScope ? ["--process-scope", "group"] : [];
    const child = spawn(process.execPath, [HELPER, ...scopeArgs, ...args], {
      cwd: ROOT,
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

function git(args, env = {}) {
  const result = spawnSync("git", ["-C", ROOT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
}

test("runs only the literal selected file and case; lifecycle code stays out", async (t) => {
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
      ["--files", selected, "--case", caseName, "--deadline-ms", "20000"],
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

test("rejects missing, empty, glob, directory, and outside-root selections before running", async () => {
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

test("unmatched and required skipped cases are failures", async () => {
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

test("invalidates the result when imported production input changes", async () => {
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

test(
  "timeout refuses detached pipe-holding escape and preserves unrelated sentinel",
  { skip: process.platform === "win32" },
  async () => {
    const dir = fixtureDirectory();
    const file = join(dir, "hangs.test.ts");
    const childPidFile = join(dir, "descendant.pid");
    const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    try {
      writeFileSync(
        file,
        testSource(
          `it("never settles", async () => { const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "inherit" }); writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid)); await new Promise(() => {}); });`,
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
      assert.match(result.stderr, /observed descendants stopped/u);
      const descendant = Number(readFileSync(childPidFile, "utf8"));
      assert.equal(isAlive(descendant), false, `owned descendant ${descendant} survived`);
      assert.equal(isAlive(unrelated.pid), true, "unrelated sentinel was killed");
    } finally {
      if (unrelated.pid) {
        try {
          process.kill(-unrelated.pid, "SIGKILL");
        } catch {}
      }
      if (existsSync(childPidFile)) {
        try {
          process.kill(Number(readFileSync(childPidFile, "utf8")), "SIGKILL");
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("preserves required harness cleanup and refuses coding-agent artifact setup", async () => {
  const rootSetup = "./test/harness.setup.ts";
  assert.deepEqual(selectedSetupFiles([rootSetup], ROOT, ["test/harness.test.ts"]), [rootSetup]);
  assert.deepEqual(selectedSetupFiles([rootSetup], ROOT, ["test/profile-config-trust.test.ts"]), [
    rootSetup,
  ]);
  assert.deepEqual(selectedSetupFiles([rootSetup], ROOT, ["test/ordinary.test.ts"]), []);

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

test("refuses an index/worktree split without running the staged selection", async () => {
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
