#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const PACKAGE_DIRECTORY = resolve(import.meta.dirname, "..");

export function runPackCheck() {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-"));

  try {
    const result = spawnSync(NPM_COMMAND, ["pack", "--dry-run", "--ignore-scripts"], {
      cwd: PACKAGE_DIRECTORY,
      env: { ...process.env, npm_config_cache: temporaryDirectory },
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.error !== undefined) {
      throw new Error(`npm pack failed: ${result.error.message}`, { cause: result.error });
    }
    if (result.status !== 0) {
      throw new Error(`npm pack failed with code ${String(result.status)}`);
    }
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runPackCheck();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
