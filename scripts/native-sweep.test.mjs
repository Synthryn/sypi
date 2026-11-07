import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const sweep = fileURLToPath(new URL("./native-sweep.mjs", import.meta.url));

/** Sweeps a throwaway tree holding one plain-JS native test that runs `body`. */
function sweepTree(body, ...args) {
  const root = mkdtempSync(join(tmpdir(), "sweep-test-"));
  try {
    mkdirSync(join(root, "tests/consumer"), { recursive: true });
    writeFileSync(
      join(root, "tests/consumer/sample.native-test.mjs"),
      `import test from "node:test";\nimport { existsSync, writeFileSync } from "node:fs";\nconst marker = ${JSON.stringify(join(root, "attempted"))};\ntest("sample", () => { ${body} });\n`,
    );
    // Inherited from this node:test run, the marker would make the inner runs print no TAP.
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
    const result = spawnSync(
      process.execPath,
      [sweep, "--no-prepare", "--jobs", "1", ...args, "sample"],
      { encoding: "utf8", env: { ...env, SYPI_NATIVE_SWEEP_ROOT: root } },
    );
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Fails the first attempt, passes the retry.
const flaky =
  'if (!existsSync(marker)) { writeFileSync(marker, ""); throw new Error("first attempt"); }';

void test("a unit that passes on its first attempt exits 0", () => {
  const result = sweepTree("");
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /Flaky/u);
});

void test("a unit that only passes on retry is reported flaky and exits non-zero", () => {
  const result = sweepTree(flaky);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Flaky/u);
  assert.match(result.output, /--allow-flaky/u);
});

void test("--allow-flaky accepts a retry-pass but still reports it", () => {
  const result = sweepTree(flaky, "--allow-flaky");
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Flaky/u);
});

void test("a unit that also fails on retry exits non-zero even with --allow-flaky", () => {
  const result = sweepTree('throw new Error("always");', "--allow-flaky");
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Failed units/u);
});

void test("discovery lists bench tests but not the environment-driven performance harness", () => {
  const root = mkdtempSync(join(tmpdir(), "sweep-test-"));
  try {
    mkdirSync(join(root, "bench"), { recursive: true });
    for (const name of ["performance", "streaming-ui"])
      writeFileSync(join(root, "bench", `${name}.native-test.ts`), "");
    const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
    const result = spawnSync(process.execPath, [sweep, "--no-prepare", "--list"], {
      encoding: "utf8",
      env: { ...env, SYPI_NATIVE_SWEEP_ROOT: root },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /bench\/streaming-ui\.native-test\.ts/u);
    assert.doesNotMatch(result.stdout, /performance/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
