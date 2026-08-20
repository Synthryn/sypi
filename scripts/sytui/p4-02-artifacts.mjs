#!/usr/bin/env node

import { join, resolve } from "node:path";

import {
  buildTierBcdArtifacts,
  loadTierBcdLab,
  validateTierBcdLab,
  writeTierBcdArtifacts,
} from "../../benchmarks/sytui/tier-bcd-lab.mjs";

function parseArguments(argv) {
  let output = null;
  let check = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      check = true;
      continue;
    }
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error("--output requires a directory");
      output = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--") continue;
    throw new Error(`unknown option ${argument}`);
  }
  if (output === null && !check) {
    const controlRoot = process.env.SYTUI_CONTROL_ROOT;
    if (controlRoot !== undefined && controlRoot.length > 0) {
      output = resolve(join(controlRoot, "artifacts", "P4-02"));
    }
  }
  return { output, check };
}

try {
  const options = parseArguments(process.argv.slice(2));
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  const artifacts = await buildTierBcdArtifacts(lab);
  if (options.output !== null && !options.check) writeTierBcdArtifacts(options.output, artifacts);
  process.stdout.write(
    `${JSON.stringify({
      ticket: "P4-02",
      testDate: validated.testDate,
      output: options.output,
      checkOnly: options.check,
      files: Object.keys(artifacts),
      status: JSON.parse(artifacts["tier-bcd-report.json"]).status,
    })}\n`,
  );
} catch (error) {
  process.stderr.write(`p4-02: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
