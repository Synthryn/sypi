import { readFileSync, writeFileSync } from "node:fs";

import { createGoldenArtifact } from "../src/index.ts";

interface Arguments {
  readonly input: string;
  readonly output: string;
  readonly reason: string;
  readonly contract: string;
  readonly profile: string;
}

function main(): void {
  const commandArgs = parseArguments(process.argv.slice(2));
  const source = readFileSync(commandArgs.input, "utf8");
  const artifact = createGoldenArtifact(
    source,
    Object.freeze({
      reason: commandArgs.reason,
      contractRevision: commandArgs.contract,
      profileVersion: commandArgs.profile,
    }),
  );
  if (!artifact.ok) {
    process.stderr.write(
      `golden update refused: ${artifact.error.code}; ${artifact.error.remedy}\n`,
    );
    process.exitCode = 2;
    return;
  }
  writeFileSync(commandArgs.output, `${artifact.value.canonicalJson}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  process.stdout.write(`golden update wrote ${commandArgs.output} (${artifact.value.sha256})\n`);
}

function parseArguments(commandLineArgs: readonly string[]): Arguments {
  const values = new Map<string, string>();
  for (let index = 0; index < commandLineArgs.length; index += 2) {
    const flag = commandLineArgs[index];
    const value = commandLineArgs[index + 1];
    if (
      flag === undefined ||
      value === undefined ||
      !flag.startsWith("--") ||
      value.startsWith("--")
    ) {
      throw new Error(
        "usage: --input FILE --output FILE --reason TEXT --contract scenarios:0.2 --profile VERSION",
      );
    }
    values.set(flag, value);
  }
  return {
    input: required(values, "--input"),
    output: required(values, "--output"),
    reason: required(values, "--reason"),
    contract: required(values, "--contract"),
    profile: required(values, "--profile"),
  };
}

function required(values: ReadonlyMap<string, string>, flag: string): string {
  const value = values.get(flag)?.trim();
  if (value === undefined || value.length === 0) throw new Error(`missing ${flag}`);
  return value;
}

try {
  main();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : "unknown golden update failure";
  process.stderr.write(`golden update refused: ${message}\n`);
  process.exitCode = 2;
}
