#!/usr/bin/env node

import { join, resolve } from "node:path";

import {
  buildArtifacts,
  loadRouteLab,
  validateRouteLab,
  writeArtifacts,
} from "../../benchmarks/sytui/route-lab.mjs";

function parseArguments(argv) {
  let outputDirectory = null;
  let checkOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      checkOnly = true;
      continue;
    }
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith("--")) {
        throw new Error("--output requires a directory");
      }
      outputDirectory = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown option ${argument}`);
  }
  if (checkOnly) outputDirectory = null;
  if (outputDirectory === null && !checkOnly) {
    const controlRoot = process.env.SYTUI_CONTROL_ROOT;
    if (controlRoot !== undefined && controlRoot.length > 0) {
      outputDirectory = resolve(join(controlRoot, "artifacts", "P4-01"));
    }
  }
  return { checkOnly, outputDirectory };
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const lab = loadRouteLab();
  const validated = validateRouteLab(lab);
  const artifacts = buildArtifacts(lab);
  if (options.outputDirectory !== null) writeArtifacts(options.outputDirectory, artifacts);
  const supported = validated.cells.filter((cell) => cell.status === "supported").length;
  const unsupported = validated.cells.filter((cell) => cell.status === "unsupported").length;
  process.stdout.write(
    `${JSON.stringify({
      ticket: "P4-01",
      testDate: validated.testDate,
      supported,
      unsupported,
      output: options.outputDirectory,
      checkOnly: options.checkOnly,
    })}\n`,
  );
}

try {
  main();
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`p4-01: ${detail}\n`);
  process.exitCode = 1;
}
