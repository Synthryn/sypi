import { existsSync } from "node:fs";
import { Type } from "typebox";
import { Compile } from "typebox/compile";
import {
  localTelemetryDatabasePath,
  type LocalTelemetryStoreOptions,
} from "./local-telemetry-store.ts";
import { openSqlite, type SqliteDatabase, type SqliteHandle } from "./sqlite.ts";

const DEFAULT_RECENT_RUN_LIMIT = 100;
const MAX_RECENT_RUN_LIMIT = 200;
const MAX_TIMESTAMP = 8_640_000_000_000_000;

const MetricSchema = Type.Number({ minimum: 0 });
const TimestampSchema = Type.Number({ minimum: 0, maximum: MAX_TIMESTAMP });

const TotalsRowSchema = Type.Object({
  run_count: MetricSchema,
  completed_run_count: MetricSchema,
  duration_ms: MetricSchema,
  turn_count: MetricSchema,
  tool_call_count: MetricSchema,
  cost_usd: MetricSchema,
  input_tokens: MetricSchema,
  output_tokens: MetricSchema,
  cache_read_tokens: MetricSchema,
  cache_write_tokens: MetricSchema,
});
const RecentRunRowSchema = Type.Object({
  started_at: TimestampSchema,
  ended_at: Type.Union([TimestampSchema, Type.Null()]),
  provider: Type.Union([Type.String(), Type.Null()]),
  model: Type.Union([Type.String(), Type.Null()]),
  turn_count: MetricSchema,
  tool_call_count: MetricSchema,
  cost_usd: MetricSchema,
  input_tokens: MetricSchema,
  output_tokens: MetricSchema,
  cache_read_tokens: MetricSchema,
  cache_write_tokens: MetricSchema,
});
const TotalsRow = Compile(TotalsRowSchema);
const RecentRunRow = Compile(RecentRunRowSchema);

export interface LocalUsageTotals {
  readonly runCount: number;
  readonly completedRunCount: number;
  readonly durationMs: number;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface LocalUsageRun {
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly provider?: string;
  readonly model?: string;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export type LocalUsageHistory =
  | { readonly status: "missing" }
  | { readonly status: "unavailable"; readonly error: string }
  | {
      readonly status: "ready";
      readonly totals: LocalUsageTotals;
      readonly runs: readonly LocalUsageRun[];
    };

export interface ReadLocalUsageHistoryOptions {
  readonly agentDir: string;
  readonly limit?: number;
  readonly exists?: (path: string) => boolean;
  readonly open?: LocalTelemetryStoreOptions["open"];
}

const TOTALS_SQL = `select
  count(*) as run_count,
  count(ended_at) as completed_run_count,
  coalesce(sum(case when ended_at > started_at then ended_at - started_at else 0 end), 0) as duration_ms,
  coalesce(sum(turn_count), 0) as turn_count,
  coalesce(sum(tool_call_count), 0) as tool_call_count,
  coalesce(sum(cost_usd), 0) as cost_usd,
  coalesce(sum(input_tokens), 0) as input_tokens,
  coalesce(sum(output_tokens), 0) as output_tokens,
  coalesce(sum(cache_read_tokens), 0) as cache_read_tokens,
  coalesce(sum(cache_write_tokens), 0) as cache_write_tokens
from runs`;

const RECENT_RUNS_SQL = `select started_at, ended_at, provider, model, turn_count, tool_call_count,
  cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
from runs
order by started_at desc, id desc
limit ?`;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function closeDatabase(database: SqliteDatabase | undefined): string | undefined {
  if (database === undefined) return undefined;
  try {
    database.close();
    return undefined;
  } catch (error: unknown) {
    return errorText(error);
  }
}

function unavailable(error: unknown, closeError?: string): LocalUsageHistory {
  const message = errorText(error);
  return {
    status: "unavailable",
    error: closeError === undefined ? message : `${message}; close failed: ${closeError}`,
  };
}

function readTotals(database: SqliteDatabase): LocalUsageTotals {
  const row = database.prepare(TOTALS_SQL).get();
  if (!TotalsRow.Check(row)) throw new Error("local telemetry totals have an invalid shape");
  return {
    runCount: row.run_count,
    completedRunCount: row.completed_run_count,
    durationMs: row.duration_ms,
    turnCount: row.turn_count,
    toolCallCount: row.tool_call_count,
    costUsd: row.cost_usd,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheWriteTokens: row.cache_write_tokens,
  };
}

function readRuns(database: SqliteDatabase, limit: number): LocalUsageRun[] {
  return database
    .prepare(RECENT_RUNS_SQL)
    .all(limit)
    .map((row) => {
      if (!RecentRunRow.Check(row)) throw new Error("local telemetry run has an invalid shape");
      return {
        startedAt: row.started_at,
        ...(row.ended_at === null ? {} : { endedAt: row.ended_at }),
        ...(row.provider === null ? {} : { provider: row.provider }),
        ...(row.model === null ? {} : { model: row.model }),
        turnCount: row.turn_count,
        toolCallCount: row.tool_call_count,
        costUsd: row.cost_usd,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cacheReadTokens: row.cache_read_tokens,
        cacheWriteTokens: row.cache_write_tokens,
      };
    });
}

/** Read aggregate and recent local run metrics without creating or mutating telemetry state. */
export async function readLocalUsageHistory(
  options: ReadLocalUsageHistoryOptions,
): Promise<LocalUsageHistory> {
  const path = localTelemetryDatabasePath(options.agentDir);
  const exists = options.exists ?? existsSync;
  try {
    if (!exists(path)) return { status: "missing" };
  } catch (error: unknown) {
    return unavailable(error);
  }

  const requestedLimit = options.limit ?? DEFAULT_RECENT_RUN_LIMIT;
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(MAX_RECENT_RUN_LIMIT, Math.floor(requestedLimit)))
    : DEFAULT_RECENT_RUN_LIMIT;
  const open: (path: string) => Promise<SqliteHandle> =
    options.open ?? ((databasePath) => openSqlite(databasePath, { readOnly: true }));
  let database: SqliteDatabase | undefined;
  try {
    database = (await open(path)).db;
    database.exec("pragma query_only = ON");
    database.exec("pragma busy_timeout = 1000");
    const history: LocalUsageHistory = {
      status: "ready",
      totals: readTotals(database),
      runs: readRuns(database, limit),
    };
    const closeError = closeDatabase(database);
    database = undefined;
    return closeError === undefined
      ? history
      : unavailable("local telemetry database could not close", closeError);
  } catch (error: unknown) {
    return unavailable(error, closeDatabase(database));
  }
}
