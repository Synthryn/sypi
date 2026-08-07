/**
 * SyPi benchmark tooling's durable owner-local evidence. Each
 * immutable run retains raw provider data beside separated token classes so a
 * reported figure can be recalculated without contacting a provider again.
 */
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { SessionLedgerEntry } from "@synthryn/sypi-coding-agent";
import { benchmarkRunsDir } from "../../packages/coding-agent/src/core/paths.ts";

const RUN_VERSION = 1;
const SAFE_RUN_ID = /^[a-z0-9][a-z0-9._-]*$/u;
const FAILURE_ARGS_LIMIT = 1500;
const FAILURE_ERROR_LIMIT = 800;
const FAILURE_CONTEXT_LIMIT = 800;
const FAILURE_CONTEXT_LINES = 12;

const TOKEN_CLASSES_SCHEMA = Type.Object(
  {
    prefix: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    history: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    retries: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    cacheRead: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  },
  { additionalProperties: false },
);

const RUN_SCHEMA = Type.Object(
  {
    version: Type.Literal(RUN_VERSION),
    runId: Type.String({ pattern: "^[a-z0-9][a-z0-9._-]*$" }),
    recordedAt: Type.String({ minLength: 1 }),
    subject: Type.String({ minLength: 1 }),
    tokens: TOKEN_CLASSES_SCHEMA,
    raw: Type.Unknown(),
  },
  { additionalProperties: false },
);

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

export type EditCallFailureClass =
  | "argument-rejected"
  | "tool-unavailable"
  | "policy-rejected"
  | "transport-failed"
  | "execution-failed";

/** Bounded, local-only evidence explaining one rejected edit call. */
export interface EditCallFailureReceipt {
  readonly tool: string;
  readonly args: string;
  readonly error: string;
  readonly context: string;
  readonly classification: EditCallFailureClass;
}

function head(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}… ${value.length - limit} more`;
}

function contextTail(value: string): string {
  const lines = value.split("\n");
  const tail = lines.slice(-FAILURE_CONTEXT_LINES).join("\n");
  const omitted = Math.max(0, lines.length - FAILURE_CONTEXT_LINES);
  const bounded = head(tail, FAILURE_CONTEXT_LIMIT);
  return omitted === 0 ? bounded : `… ${omitted} earlier line(s)\n${bounded}`;
}

function serializeArgs(value: unknown): string {
  try {
    return head(JSON.stringify(value) ?? "undefined", FAILURE_ARGS_LIMIT);
  } catch {
    return "[unserializable arguments]";
  }
}

/** Classify a rejection without guessing about the model's intent. */
export function classifyEditCallFailure(error: string): EditCallFailureClass {
  const normalized = error.toLowerCase();
  if (/unknown tool|tool .*not found|not registered/.test(normalized)) return "tool-unavailable";
  if (/permission|denied|blocked|not allowed/.test(normalized)) return "policy-rejected";
  if (/timeout|timed out|network|econn|socket/.test(normalized)) return "transport-failed";
  if (/schema|invalid|expected|required|must be|validation/.test(normalized))
    return "argument-rejected";
  return "execution-failed";
}

/**
 * Build a deliberately bounded receipt for an edit-call failure. `context` is
 * the assistant text before the call, never a session transcript.
 */
export function editCallFailureReceipt(input: {
  readonly tool: string;
  readonly args: unknown;
  readonly error: string;
  readonly context: string;
}): EditCallFailureReceipt {
  return Object.freeze({
    tool: input.tool,
    args: serializeArgs(input.args),
    error: head(input.error, FAILURE_ERROR_LIMIT),
    context: contextTail(input.context),
    classification: classifyEditCallFailure(input.error),
  });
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
