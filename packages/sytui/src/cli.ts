#!/usr/bin/env node

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateSytuiStarter, SytuiStarterError, type SytuiStarterOptions } from "./starter.ts";

const USAGE = `usage: sytui starter <directory> [--name <package-name>]`;

function parseStarterArguments(arguments_: readonly string[]): SytuiStarterOptions {
  if (arguments_.length === 0 || arguments_[0] === "--help") {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      USAGE,
      "pass an empty destination directory to generate a starter",
    );
  }
  const directory = arguments_[0];
  if (directory === undefined || directory.startsWith("--")) {
    throw new SytuiStarterError(
      "starter-invalid-directory",
      USAGE,
      "pass an empty destination directory to generate a starter",
    );
  }
  let name: string | undefined;
  for (let index = 1; index < arguments_.length; index += 1) {
    const argument = arguments_[index];
    if (argument !== "--name") {
      throw new SytuiStarterError(
        "starter-invalid-name",
        `unknown starter option: ${argument ?? ""}`,
        USAGE,
      );
    }
    const next = arguments_[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new SytuiStarterError("starter-invalid-name", "--name requires a package name", USAGE);
    }
    if (name !== undefined) {
      throw new SytuiStarterError(
        "starter-invalid-name",
        "--name may only be supplied once",
        USAGE,
      );
    }
    name = next;
    index += 1;
  }
  return name === undefined ? { directory } : { directory, name };
}

function run(arguments_: readonly string[]): void {
  const [command, ...rest] = arguments_;
  if (command !== "starter") {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 1;
    return;
  }
  try {
    const result = generateSytuiStarter(parseStarterArguments(rest));
    process.stdout.write(
      `sytui starter: created ${result.packageName} in ${result.directory}\n` +
        `sytui starter: ${String(result.files.length)} files written\n`,
    );
  } catch (cause: unknown) {
    const message = cause instanceof SytuiStarterError ? cause.message : String(cause);
    const remedy = cause instanceof SytuiStarterError ? ` — ${cause.remedy}` : "";
    process.stderr.write(`sytui starter: ${message}${remedy}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2));
}
