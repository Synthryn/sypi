import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HELPER = join(ROOT, "scripts", "test.mjs");

function runHelper(args, { env = {}, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HELPER, ...args], {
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

function testSource(body) {
  return `import { it } from "vitest";\nimport { readFileSync, writeFileSync } from "node:fs";\nimport { spawn } from "node:child_process";\n${body}\n`;
}

test("runs only the literal selected file and case; lifecycle code stays out", async () => {
  const dir = fixtureDirectory();
  const bin = join(dir, "bin");
  const marker = join(dir, "selected.marker");
  const neighboringMarker = join(dir, "neighbor.marker");
  const selected = join(dir, "requested[one].test.ts");
  const neighbor = join(dir, "neighbor.test.ts");
  const npmMarker = join(dir, "npm.marker");
  const caseName = "literal [case] + prompt?";
  try {
    await mkdir(bin);
    writeFileSync(
      selected,
      testSource(
        `it(${JSON.stringify(caseName)}, () => { writeFileSync(${JSON.stringify(marker)}, "ran"); }); it.todo("unselected todo case");`,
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
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /files=.*requested\[one\]\.test\.ts/u);
    assert.ok(result.stdout.includes(JSON.stringify({ name: caseName, status: "passed" })));
    assert.match(result.stdout, /input=[a-f0-9]{64}/u);
    assert.equal(readFileSync(marker, "utf8"), "ran");
    assert.equal(existsSync(neighboringMarker), false);
    assert.equal(existsSync(npmMarker), false);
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

test("invalidates the result when selected source changes during execution", async () => {
  const dir = fixtureDirectory();
  const file = join(dir, "changes.test.ts");
  try {
    writeFileSync(
      file,
      testSource(
        `it("changes input", () => { writeFileSync(${JSON.stringify(file)}, readFileSync(${JSON.stringify(file)}, "utf8") + "\\n// changed\\n"); });`,
      ),
    );
    const result = await runHelper(["--files", file, "--deadline-ms", "20000"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /validated inputs changed during execution/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "timeout kills its owned process group and preserves an unrelated sentinel",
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
          `it("never settles", async () => { const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid)); await new Promise(() => {}); });`,
        ),
      );
      const result = await runHelper(["--files", file, "--deadline-ms", "3500"], {
        timeoutMs: 10_000,
      });
      assert.equal(result.timedOut, false, result.stderr);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, /timed out after 3500ms.*cleanup=.*verified/u);
      const descendant = Number(readFileSync(childPidFile, "utf8"));
      assert.equal(isAlive(descendant), false, `owned descendant ${descendant} survived`);
      assert.equal(isAlive(unrelated.pid), true, "unrelated sentinel was killed");
    } finally {
      if (unrelated.pid) {
        try {
          process.kill(-unrelated.pid, "SIGKILL");
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}
