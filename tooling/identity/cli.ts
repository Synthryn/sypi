#!/usr/bin/env -S npx tsx
/**
 * Operational front door for identity-drift detection. Every subcommand is a
 * thin wrapper over the tested library modules; this file decides nothing.
 *
 * Usage:
 *   tsx tooling/identity/cli.ts check
 *   tsx tooling/identity/cli.ts gate
 *   tsx tooling/identity/cli.ts record --identity anthropic --field client-id \
 *     --value "..." --from "read from the installed client 2.1.220" [--unverified]
 *   tsx tooling/identity/cli.ts staleness
 */
import { formatRow, formatSummary, type RecordedSample } from "./check.ts";
import { buildGateReport, buildReport } from "./report.ts";
import { sampleKey, writeSample } from "./samples.ts";
import {
  DEFAULT_CADENCE_CRON,
  decideStaleness,
  readIdentityState,
  writeIdentityState,
} from "./state.ts";

function flags(argv: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined || !token.startsWith("--")) continue;
    const next = argv[i + 1];
    out.set(token.slice(2), next !== undefined && !next.startsWith("--") ? next : "");
    if (next !== undefined && !next.startsWith("--")) i += 1;
  }
  return out;
}

function requireFlag(map: Map<string, string>, key: string): string {
  const value = map.get(key);
  if (value === undefined || value === "") {
    throw new Error(`identity cli: --${key} is required`);
  }
  return value;
}

function cmdCheck(): void {
  const now = Date.now();
  const report = buildReport(undefined, undefined, now);
  console.log(formatSummary(report));
  for (const row of report.rows) console.log(formatRow(row));

  const previous = readIdentityState();
  writeIdentityState({
    lastCheckedAt: new Date(now).toISOString(),
    driftCount: report.counts.drift,
    uncheckedCount: report.counts.unchecked,
    cadenceCron: previous?.cadenceCron ?? DEFAULT_CADENCE_CRON,
  });

  if (report.hasDrift) {
    console.error(
      "identity drift detected - re-derive the presented identity from the real client",
    );
    process.exitCode = 1;
  }
}

function cmdGate(): void {
  const report = buildGateReport();
  console.log(formatSummary(report));
  for (const row of report.rows) {
    if (row.status === "drift") console.log(formatRow(row));
  }
  if (report.hasDrift) process.exitCode = 1;
}

function cmdRecord(map: Map<string, string>): void {
  const identity = requireFlag(map, "identity");
  const field = requireFlag(map, "field");
  const sample: RecordedSample = {
    value: requireFlag(map, "value"),
    observedFrom: requireFlag(map, "from"),
    observedAt: new Date().toISOString().slice(0, 10),
    verified: !map.has("unverified"),
  };
  writeSample(sampleKey(identity, field), sample);
  console.log(
    `recorded: ${identity}/${field} ${sample.verified ? "verified" : "UNVERIFIED"} - ${sample.observedFrom}`,
  );
}

function cmdStaleness(): void {
  const decision = decideStaleness(readIdentityState(), Date.now());
  console.log(
    decision.overdue
      ? (decision.banner ?? "identity drift check overdue")
      : "identity drift check up to date",
  );
  if (decision.overdue) process.exitCode = 1;
}

function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  const map = flags(rest);
  switch (command) {
    case "check":
      return cmdCheck();
    case "gate":
      return cmdGate();
    case "record":
      return cmdRecord(map);
    case "staleness":
      return cmdStaleness();
    default:
      console.error("usage: cli.ts <check|gate|record|staleness> [flags]");
      process.exitCode = 1;
      return;
  }
}

try {
  main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
