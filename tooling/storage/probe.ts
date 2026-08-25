/**
 * Run the session-storage exercise and print the report as one JSON document.
 *
 * This entry exists so the same behaviour can be measured three ways: under
 * Node, under Bun from source, and inside a `bun build --compile` binary run
 * from a directory with no checkout beside it. This is the only way to learn what a
 * downloaded release can do with its session store.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exerciseSessionStorage } from "./exercise.ts";

async function main(): Promise<void> {
  const root = process.argv[2] ?? mkdtempSync(join(tmpdir(), "sypi-storage-probe-"));
  const report = await exerciseSessionStorage(root);
  console.log(JSON.stringify(report, null, 2));
  if (report.entries < 1 || report.listed !== 1 || report.remaining !== 0) process.exitCode = 1;
}

await main();
