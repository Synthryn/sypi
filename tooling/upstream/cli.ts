#!/usr/bin/env -S npx tsx
/**
 * Operational front door for the weekly upstream review — no dependencies,
 * a hand-rolled flag parser. Every subcommand is a thin wrapper over the
 * tested library modules; this file makes no triage judgment calls itself.
 *
 * Usage:
 *   tsx tooling/upstream/cli.ts derive-repo
 *   tsx tooling/upstream/cli.ts fetch
 *   tsx tooling/upstream/cli.ts pending --version 0.82.2
 *   tsx tooling/upstream/cli.ts record --version 0.82.2 --section Fixed \
 *     --bucket security --summary "..." --decision adopt --rationale "..." [--ticket T-NNN] [--ref URL]
 *   tsx tooling/upstream/cli.ts mark-reviewed --version 0.82.2
 *   tsx tooling/upstream/cli.ts staleness
 */
import { modelDataAge } from "../../scripts/model-data.ts";
import { parseChangelog, versionsSince } from "./changelog.ts";
import { loadChangelog } from "./fetch.ts";
import { outOfScopeRollupLine, triageVersion, unrecordedCandidates } from "./review.ts";
import { deriveSourceRepo } from "./repo.ts";
import { DEFAULT_CADENCE_CRON } from "./schedule.ts";
import {
  type DecisionRow,
  readDecisions,
  readUpstreamState,
  recordDecision,
  setOutOfScopeCount,
  writeUpstreamState,
} from "./state.ts";
import { decideStaleness } from "./staleness.ts";
import { priorityFor } from "./triage.ts";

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
    throw new Error(`upstream-watch cli: --${key} is required`);
  }
  return value;
}

function requireRepo(): string {
  const derived = deriveSourceRepo();
  if (derived === undefined) {
    throw new Error(
      "upstream-watch cli: could not derive upstream's repo slug from packages/*/package.json",
    );
  }
  if (derived.disagreeing.length > 0) {
    console.error(
      `upstream-watch cli: WARNING vendored manifests disagree on repo slug — using "${derived.slug}" ` +
        `(${derived.agreeing.join(", ")}); disagreeing: ${derived.disagreeing.join(", ")}`,
    );
  }
  return derived.slug;
}

async function cmdDeriveRepo(): Promise<void> {
  const derived = deriveSourceRepo();
  if (derived === undefined) {
    console.log("no repo slug derivable — packages/*/package.json absent or unreadable");
    return;
  }
  console.log(derived.slug);
  if (derived.disagreeing.length > 0) {
    console.error(`WARNING: disagreeing manifests: ${derived.disagreeing.join(", ")}`);
  }
}

async function cmdFetch(): Promise<void> {
  const repoSlug = requireRepo();
  const state = readUpstreamState();
  const lastReviewed = state?.lastReviewedVersion ?? "0.0.0";
  const loaded = await loadChangelog(repoSlug);
  if (loaded === undefined) {
    console.log(
      `no changelog available (network unreachable and no vendored copy found for ${repoSlug})`,
    );
    return;
  }
  const entries = versionsSince(parseChangelog(loaded.text), lastReviewed);
  if (entries.length === 0) {
    console.log(`up to date — nothing newer than ${lastReviewed} (source: ${loaded.source})`);
    return;
  }
  console.log(`${entries.length} release(s) since ${lastReviewed} (source: ${loaded.source}):`);
  for (const entry of entries) {
    const triage = triageVersion(entry);
    setOutOfScopeCount(entry.version, triage.outOfScopeCount);
    console.log(`\n${entry.version} — ${triage.candidates.length} candidate(s) to triage`);
    console.log(`  ${outOfScopeRollupLine(triage)}`);
    for (const candidate of triage.candidates) {
      const priority = priorityFor([candidate.bucket], candidate.section);
      console.log(
        `  [${candidate.bucket}/${priority}] (${candidate.section}) ${candidate.summary}`,
      );
    }
  }
}

async function cmdPending(map: Map<string, string>): Promise<void> {
  const version = requireFlag(map, "version");
  const decisions = readDecisions(version);
  // Re-derive the candidate set the same way `fetch` produced it so a rerun
  // is idempotent; the caller is expected to have run `fetch` first.
  const repoSlug = requireRepo();
  const loaded = await loadChangelog(repoSlug);
  if (loaded === undefined) {
    throw new Error("upstream-watch cli: no changelog source available to recompute candidates");
  }
  const entry = parseChangelog(loaded.text).find((candidate) => candidate.version === version);
  if (entry === undefined) {
    console.log(`no changelog entry for ${version}`);
    return;
  }
  const triage = triageVersion(entry);
  const pending = unrecordedCandidates(triage.candidates, decisions);
  if (pending.length === 0) {
    console.log(`${version}: every in-scope bullet has a recorded decision`);
    return;
  }
  console.log(`${version}: ${pending.length} bullet(s) still need a decision`);
  for (const candidate of pending) {
    console.log(`  [${candidate.bucket}] (${candidate.section}) ${candidate.summary}`);
  }
  process.exitCode = 1;
}

async function cmdRecord(map: Map<string, string>): Promise<void> {
  const row: DecisionRow = {
    version: requireFlag(map, "version"),
    section: requireFlag(map, "section"),
    bucket: requireFlag(map, "bucket") as DecisionRow["bucket"],
    summary: requireFlag(map, "summary"),
    upstreamRef: map.get("ref") ?? null,
    decision: requireFlag(map, "decision") as DecisionRow["decision"],
    rationale: requireFlag(map, "rationale"),
    ticket: map.get("ticket") ?? null,
    reviewedAt: new Date().toISOString(),
  };
  recordDecision(row);
  console.log(`recorded: ${row.version} [${row.bucket}] ${row.decision} — ${row.summary}`);
}

async function cmdMarkReviewed(map: Map<string, string>): Promise<void> {
  const version = requireFlag(map, "version");
  const repoSlug = requireRepo(); // re-derived fresh, never trusted from the old state
  const previous = readUpstreamState();
  writeUpstreamState({
    lastReviewedVersion: version,
    lastReviewedAt: new Date().toISOString(),
    sourceRepo: repoSlug,
    cadenceCron: previous?.cadenceCron ?? DEFAULT_CADENCE_CRON,
  });
  console.log(`marked reviewed: ${version} (source: ${repoSlug})`);
}

async function cmdStaleness(): Promise<void> {
  const now = Date.now();
  const decision = decideStaleness(readUpstreamState(), now);
  console.log(
    decision.overdue
      ? (decision.banner ?? "upstream review overdue")
      : "upstream review up to date",
  );

  // The model-data refresh rides this job rather than carrying its own scheduler.
  // Age comes from the committed manifest's own stamp, so the probe stays offline
  // and the calendar never reaches the exit status, which belongs to the review.
  const age = modelDataAge(now);
  if (age === undefined) {
    console.log("model data age unreadable - run `npm run model-data -- --refresh`");
  } else if (age.level === "fresh") {
    console.log(`model data ${age.ageDays}d old - no refresh due`);
  } else {
    console.log(
      `model data ${age.ageDays}d old - raise a refresh with \`npm run model-data -- --refresh\``,
    );
  }

  if (decision.overdue) process.exitCode = 1;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const map = flags(rest);
  switch (command) {
    case "derive-repo":
      return cmdDeriveRepo();
    case "fetch":
      return cmdFetch();
    case "pending":
      return cmdPending(map);
    case "record":
      return cmdRecord(map);
    case "mark-reviewed":
      return cmdMarkReviewed(map);
    case "staleness":
      return cmdStaleness();
    default:
      console.error(
        "usage: cli.ts <derive-repo|fetch|pending|record|mark-reviewed|staleness> [flags]",
      );
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
