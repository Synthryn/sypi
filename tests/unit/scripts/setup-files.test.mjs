import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { readSetupInput } from "../../../scripts/setup.mjs";

const SETUP = fileURLToPath(new URL("../../../scripts/setup.mjs", import.meta.url));

void test("setup reads regular-file bytes and follows symlinks to regular files", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-setup-files-"));
  try {
    const regular = join(directory, "regular");
    const symlink = join(directory, "symlink");
    const bytes = Buffer.from([0, 1, 2, 255]);
    writeFileSync(regular, bytes);
    symlinkSync(regular, symlink);

    assert.deepEqual(readSetupInput(regular), bytes);
    assert.deepEqual(readSetupInput(symlink), bytes);
    assert.equal(readSetupInput(regular, "utf8"), bytes.toString("utf8"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("setup CLI rejects invalid arguments through both real and symlink paths", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-setup-fifo-"));
  try {
    const symlink = join(directory, "setup.mjs");
    symlinkSync(SETUP, symlink);
    const options = {
      encoding: "utf8",
      killSignal: "SIGKILL",
      timeout: 2_000,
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

void test("readSetupInput rejects a FIFO without blocking", () => {
  const directory = mkdtempSync(join(tmpdir(), "sypi-setup-fifo-"));
  try {
    const fifo = join(directory, "input");
    execFileSync("/usr/bin/mkfifo", [fifo], {
      encoding: "utf8",
      killSignal: "SIGKILL",
      timeout: 1_000,
      maxBuffer: 16_384,
    });

    const source = `
      import { readSetupInput } from ${JSON.stringify(pathToFileURL(SETUP).href)};
      try {
        readSetupInput(${JSON.stringify(fifo)});
        console.error("unexpectedly read the FIFO");
        process.exitCode = 1;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("refusing non-regular setup input:")) {
          console.log(error.message);
        } else {
          console.error(error);
          process.exitCode = 2;
        }
      }
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", source], {
      encoding: "utf8",
      killSignal: "SIGKILL",
      timeout: 2_000,
      maxBuffer: 16_384,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.signal, null, "readSetupInput must reject the FIFO instead of hanging");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /refusing non-regular setup input:/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test("importing setup does not run its CLI checks", () => {
  assert.equal(process.exitCode, undefined);
});
