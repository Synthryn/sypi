#!/usr/bin/env -S npx tsx
/**
 * On-demand front door for the tracker id scanner. The tracker is gitignored, so
 * this never joins the green gate: a clean checkout has no `tasks/`, and a
 * missing tracker is reported rather than passed silently.
 * Usage: tsx tooling/task-ids/cli.ts [--root <tracker dir>]
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatAdvisory, formatFinding, scanTracker } from "./scan.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function trackerRoot(argv: readonly string[]): string {
  const flag = argv.indexOf("--root");
  const value = flag === -1 ? undefined : argv[flag + 1];
  return value === undefined || value === "" ? join(REPO_ROOT, "tasks") : value;
}

function main(): void {
  const root = trackerRoot(process.argv.slice(2));
  if (!existsSync(root)) {
    console.error(`task-ids: no tracker at ${root} - pass --root <dir> for another checkout`);
    process.exitCode = 1;
    return;
  }

  const result = scanTracker(root);
  console.log(
    `task-ids: ${result.liveCount} live, ${result.archiveCount} archived, next safe id T-${result.nextSafeId}`,
  );
  for (const advisory of result.advisories) console.log(formatAdvisory(advisory));
  for (const finding of result.findings) console.error(formatFinding(finding));

  if (result.findings.length > 0) {
    console.error(`task-ids: ${result.findings.length} problem(s)`);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
