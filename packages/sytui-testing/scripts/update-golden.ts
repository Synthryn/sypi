import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { parseJsonStrict, type JsonValue } from "@sytui/spec";

import { createGoldenArtifact, formatStructuralDiff, structuralDiff } from "../src/index.ts";

interface Arguments {
  readonly input: string;
  readonly output: string;
  readonly reason: string;
  readonly contract: string;
  readonly profile: string;
  readonly reviewedDiff: boolean;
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
      reviewedDiff: commandArgs.reviewedDiff,
    }),
  );
  if (!artifact.ok) {
    process.stderr.write(
      `golden update refused: ${artifact.error.code}; ${artifact.error.remedy}\n`,
    );
    process.exitCode = 2;
    return;
  }
  const previous = readPreviousGolden(commandArgs.output);
  const next = parseJsonStrict(artifact.value.canonicalJson);
  if (!next.ok) throw new Error(`generated golden is not valid JSON: ${next.error.code}`);
  const diff =
    previous === null
      ? "added new golden artifact"
      : formatStructuralDiff(structuralDiff(previous, next.value));
  process.stdout.write(`golden diff:\n${diff}\n`);
  if (previous !== null && diff === "no differences") {
    process.stdout.write(`golden update skipped ${commandArgs.output} (unchanged)\n`);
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
  let reviewedDiff = false;
  let index = 0;
  while (index < commandLineArgs.length) {
    const flag = commandLineArgs[index];
    if (flag === "--reviewed-diff") {
      reviewedDiff = true;
      index += 1;
      continue;
    }
    const value = commandLineArgs[index + 1];
    if (
      flag === undefined ||
      value === undefined ||
      !flag.startsWith("--") ||
      value.startsWith("--")
    ) {
      throw new Error(
        "usage: --input FILE --output FILE --reason TEXT --contract scenarios:0.2 --profile VERSION --reviewed-diff",
      );
    }
    values.set(flag, value);
    index += 2;
  }
  return {
    input: required(values, "--input"),
    output: required(values, "--output"),
    reason: required(values, "--reason"),
    contract: required(values, "--contract"),
    profile: required(values, "--profile"),
    reviewedDiff,
  };
}

function readPreviousGolden(path: string): JsonValue | null {
  if (!existsSync(path)) return null;
  const parsed = parseJsonStrict(readFileSync(path, "utf8"));
  if (!parsed.ok) throw new Error(`existing golden is not valid JSON: ${parsed.error.code}`);
  return parsed.value;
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
