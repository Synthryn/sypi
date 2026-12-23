import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const guard = new URL("../../../scripts/ci-test-summary.mjs", import.meta.url);

void test("CI TAP guard counts executed cases rather than successful module loads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "sypi-ci-summary-"));
  const file = join(directory, "selection.test.mjs");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    for (const [source, expected, passes] of [
      ["export {};", 1, false],
      ['import test from "node:test"; test("runs", () => {});', 1, true],
      ['import test from "node:test"; test("runs", () => {});', 2, false],
      ['import test from "node:test"; test("fails", () => { throw Error("broken"); });', 1, false],
      ['import test from "node:test"; test.skip("skipped", () => {});', 1, false],
    ]) {
      await writeFile(file, source);
      const result = spawnSync(
        process.execPath,
        ["--test", "--test-reporter=tap", "--test-concurrency=1", file],
        { encoding: "utf8", timeout: 60_000, env },
      );
      assert.ifError(result.error);
      const checked = spawnSync(process.execPath, [guard.pathname, String(expected), file], {
        input: result.stdout,
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.ifError(checked.error);
      assert.equal(checked.status === 0, passes, `${checked.stderr}\n${result.stdout}`);
      assert.equal(checked.stdout, result.stdout);
      if (source === "export {};") assert.equal(result.status, 0, result.stderr);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
