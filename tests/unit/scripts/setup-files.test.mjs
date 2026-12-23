import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SETUP = fileURLToPath(new URL("../../../scripts/setup.mjs", import.meta.url));

void test("setup CLI rejects invalid arguments through both real and symlink paths", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-setup-cli-"));
  try {
    const symlink = join(directory, "setup.mjs");
    symlinkSync(SETUP, symlink);
    const options = {
      encoding: "utf8",
      killSignal: "SIGKILL",
      timeout: 60_000,
      maxBuffer: 16_384,
    };
    const direct = spawnSync(process.execPath, [SETUP, "--invalid"], options);
    const viaSymlink = spawnSync(process.execPath, [symlink, "--invalid"], options);

    assert.equal(direct.error, undefined, direct.error?.message);
    assert.equal(viaSymlink.error, undefined, viaSymlink.error?.message);
    assert.equal(direct.signal, null);
    assert.equal(viaSymlink.signal, null);
    assert.equal(direct.status, 1, direct.stderr);
    assert.equal(viaSymlink.status, direct.status, viaSymlink.stderr);
    assert.equal(viaSymlink.stderr, direct.stderr);
    assert.match(direct.stderr, /usage: pnpm run setup/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
