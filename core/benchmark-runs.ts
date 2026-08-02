/**
 * sypi-core/benchmark-runs — durable owner-local benchmark evidence. Each
 * immutable run retains raw provider data beside separated token classes so a
 * reported figure can be recalculated without contacting a provider again.
 */
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { SessionLedgerEntry } from "@synthryn/sypi-coding-agent";
import { benchmarkRunsDir } from "./paths.ts";

const RUN_VERSION = 1;
const SAFE_RUN_ID = /^[a-z0-9][a-z0-9._-]*$/u;

const TOKEN_CLASSES_SCHEMA = Type.Object({
  prefix: Type.Integer({ minimum: 0 }),
  history: Type.Integer({ minimum: 0 }),
  retries: Type.Integer({ minimum: 0 }),
  cacheRead: Type.Integer({ minimum: 0 }),
});

const RUN_SCHEMA = Type.Object({
  version: Type.Literal(RUN_VERSION),
  runId: Type.String({ pattern: "^[a-z0-9][a-z0-9._-]*$" }),
  recordedAt: Type.String(),
  subject: Type.String({ minLength: 1 }),
  tokens: TOKEN_CLASSES_SCHEMA,
  raw: Type.Unknown(),
});

/** Independent token classes from a benchmark's complete raw trace. */
export type BenchmarkTokenClasses = Static<typeof TOKEN_CLASSES_SCHEMA>;

/** Immutable raw evidence recorded for one benchmark run. */
export type BenchmarkRun = Static<typeof RUN_SCHEMA>;

export interface BenchmarkRunInput {
  readonly runId: string;
  readonly recordedAt: string;
  readonly subject: string;
  readonly tokens: BenchmarkTokenClasses;
  readonly raw: unknown;
}

/** Content-free durable evidence projected from the session ledger. */
export interface BenchmarkLedgerRaw {
  readonly source: "session-ledger-v4";
  readonly entries: readonly SessionLedgerEntry[];
}

/**
 * Preserve content-free session records as raw benchmark evidence.
 * This is an artifact projection, not a second ledger or a writer to sessions.
 */
export function benchmarkLedgerRaw(entries: readonly SessionLedgerEntry[]): BenchmarkLedgerRaw {
  return Object.freeze({
    source: "session-ledger-v4" as const,
    entries: Object.freeze(entries.map((entry) => ({ ...entry }))),
  });
}

/** Full path for one run, after rejecting names that could escape state. */
export function benchmarkRunPath(runId: string): string {
  if (!SAFE_RUN_ID.test(runId)) throw new Error(`invalid benchmark run id "${runId}"`);
  return join(benchmarkRunsDir(), `run-${runId}.json`);
}

/** Total separately-accounted tokens; cache reads remain visible, not folded in. */
export function accountedTokens(tokens: BenchmarkTokenClasses): number {
  return tokens.prefix + tokens.history + tokens.retries + tokens.cacheRead;
}

function makeRun(input: BenchmarkRunInput): BenchmarkRun {
  const run: BenchmarkRun = { version: RUN_VERSION, ...input };
  if (!Check(RUN_SCHEMA, run)) throw new Error("invalid benchmark run");
  return run;
}

/**
 * Archive immutable raw evidence under `<state>/benchmarks/`. Duplicate ids
 * fail instead of replacing an earlier result; `link` publishes atomically.
 */
export function archiveBenchmarkRun(input: BenchmarkRunInput): string {
  const run = makeRun(input);
  const path = benchmarkRunPath(run.runId);
  if (existsSync(path)) throw new Error(`benchmark run already exists "${run.runId}"`);
  const tempDir = mkdtempSync(join(benchmarkRunsDir(), ".run-"));
  const temp = join(tempDir, "evidence.json");
  writeFileSync(temp, `${JSON.stringify(run, null, 2)}\n`, { mode: 0o600 });
  try {
    linkSync(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`benchmark run already exists "${run.runId}"`, { cause: error });
    }
    throw error;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  return path;
}

/** Load one archived run; missing, corrupt and wrong-version data is rejected. */
export function readBenchmarkRun(runId: string): BenchmarkRun | undefined {
  const path = benchmarkRunPath(runId);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`invalid benchmark run "${runId}"`, { cause: error });
  }
  if (!Check(RUN_SCHEMA, parsed)) throw new Error(`invalid benchmark run "${runId}"`);
  return parsed;
}
