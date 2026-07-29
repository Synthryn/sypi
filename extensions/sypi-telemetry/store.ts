/**
 * sypi-telemetry/store: the SQLite sink (four tables: runs, turns,
 * tool_calls, provider_requests). Fails open on an unavailable DB — every
 * insert becomes a silent no-op rather than crashing a hook, because telemetry
 * must never be the reason a turn fails.
 */
import { join } from "node:path";
import { stateDir } from "../../core/paths.ts";
import { openSqlite, type SqliteDatabase } from "../../core/sqlite.ts";

/**
 * Bounded growth (row-cap prune, not age-based): a fixed cap is O(1) to
 * enforce via a rowid comparison and bounds worst-case DB size regardless of
 * how long sypi has been running. Raise these if you want a longer
 * queryable history.
 */
export const MAX_RUNS = 2_000;
export const MAX_TURNS = 20_000;
export const MAX_TOOL_CALLS = 50_000;
export const MAX_PROVIDER_REQUESTS = 50_000;

// One statement per entry: `exec` on the shared handle runs only the first
// statement of a script on one of the runtimes it serves.
const SCHEMA = [
  `create table if not exists runs(
    id integer primary key autoincrement,
    run_id text unique not null,
    session_id text not null,
    cwd text not null,
    started_at integer not null,
    ended_at integer,
    provider text,
    model text,
    turn_count integer not null default 0,
    tool_call_count integer not null default 0,
    cost_usd real not null default 0,
    input_tokens integer not null default 0,
    output_tokens integer not null default 0,
    cache_read_tokens integer not null default 0,
    cache_write_tokens integer not null default 0
  )`,
  `create index if not exists runs_started on runs(started_at)`,
  `create table if not exists turns(
    id integer primary key autoincrement,
    run_id text not null,
    turn_index integer not null,
    started_at integer not null,
    ended_at integer not null,
    latency_ms integer not null,
    provider text,
    model text,
    cost_usd real not null default 0,
    input_tokens integer not null default 0,
    output_tokens integer not null default 0,
    cache_read_tokens integer not null default 0,
    cache_write_tokens integer not null default 0
  )`,
  `create index if not exists turns_run on turns(run_id)`,
  `create table if not exists tool_calls(
    id integer primary key autoincrement,
    run_id text not null,
    turn_index integer,
    tool_call_id text not null,
    tool_name text not null,
    started_at integer not null,
    ended_at integer not null,
    latency_ms integer not null,
    is_error integer not null default 0
  )`,
  `create index if not exists tool_calls_run on tool_calls(run_id)`,
  `create table if not exists provider_requests(
    id integer primary key autoincrement,
    run_id text,
    started_at integer not null,
    ended_at integer not null,
    latency_ms integer not null,
    status integer,
    provider text,
    model text
  )`,
  `create index if not exists provider_requests_run on provider_requests(run_id)`,
] as const;

let db: SqliteDatabase | undefined;
let opening: Promise<SqliteDatabase | undefined> | undefined;

/**
 * Settle-once open through the runtime-neutral core seam. A settled
 * `undefined` promise is the unavailability latch: no driver (or an unopenable
 * DB) is decided once, and every later insert resolves as a no-op.
 */
function openDb(): Promise<SqliteDatabase | undefined> {
  opening ??= (async (): Promise<SqliteDatabase | undefined> => {
    try {
      const path = join(stateDir("telemetry"), "telemetry.db");
      const handle = await openSqlite(path);
      for (const statement of SCHEMA) handle.db.exec(statement);
      db = handle.db;
      return db;
    } catch {
      return undefined; // no SQLite driver on this host: recording stays a no-op
    }
  })();
  return opening;
}

/** Drop the cached handle (tests, so a fresh temp home opens a fresh DB). */
export function resetTelemetryDb(): void {
  if (db !== undefined) {
    try {
      db.close();
    } catch {
      // already closed / vanished, nothing to release
    }
  }
  db = undefined;
  opening = undefined;
}

export interface RunStart {
  readonly runId: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly startedAt: number;
  readonly provider: string | undefined;
  readonly model: string | undefined;
}

export async function insertRun(run: RunStart): Promise<void> {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(
      `insert into runs(run_id, session_id, cwd, started_at, provider, model)
       values (?, ?, ?, ?, ?, ?)`,
    )
    .run(run.runId, run.sessionId, run.cwd, run.startedAt, run.provider ?? null, run.model ?? null);
}

export interface RunFinish {
  readonly runId: string;
  readonly endedAt: number;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export async function finishRun(run: RunFinish): Promise<void> {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(
      `update runs set ended_at = ?, turn_count = ?, tool_call_count = ?, cost_usd = ?,
         input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?
       where run_id = ?`,
    )
    .run(
      run.endedAt,
      run.turnCount,
      run.toolCallCount,
      run.costUsd,
      run.inputTokens,
      run.outputTokens,
      run.cacheReadTokens,
      run.cacheWriteTokens,
      run.runId,
    );
}

export interface TurnRecord {
  readonly runId: string;
  readonly turnIndex: number;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly latencyMs: number;
  readonly provider: string | undefined;
  readonly model: string | undefined;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export async function insertTurn(turn: TurnRecord): Promise<void> {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(
      `insert into turns(run_id, turn_index, started_at, ended_at, latency_ms, provider, model,
         cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      turn.runId,
      turn.turnIndex,
      turn.startedAt,
      turn.endedAt,
      turn.latencyMs,
      turn.provider ?? null,
      turn.model ?? null,
      turn.costUsd,
      turn.inputTokens,
      turn.outputTokens,
      turn.cacheReadTokens,
      turn.cacheWriteTokens,
    );
}

export interface ToolCallRecord {
  readonly runId: string;
  readonly turnIndex: number | undefined;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly latencyMs: number;
  readonly isError: boolean;
}

export async function insertToolCall(call: ToolCallRecord): Promise<void> {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(
      `insert into tool_calls(run_id, turn_index, tool_call_id, tool_name, started_at, ended_at,
         latency_ms, is_error)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      call.runId,
      call.turnIndex ?? null,
      call.toolCallId,
      call.toolName,
      call.startedAt,
      call.endedAt,
      call.latencyMs,
      call.isError ? 1 : 0,
    );
}

export interface ProviderRequestRecord {
  readonly runId: string | undefined;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly latencyMs: number;
  readonly status: number | undefined;
  readonly provider: string | undefined;
  readonly model: string | undefined;
}

export async function insertProviderRequest(req: ProviderRequestRecord): Promise<void> {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(
      `insert into provider_requests(run_id, started_at, ended_at, latency_ms, status, provider, model)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      req.runId ?? null,
      req.startedAt,
      req.endedAt,
      req.latencyMs,
      req.status ?? null,
      req.provider ?? null,
      req.model ?? null,
    );
}

/** Row-cap sweep: keep only the most recent `cap` rows in `table` (by `id`). */
function pruneTable(conn: SqliteDatabase, table: string, cap: number): void {
  conn.exec(
    `delete from ${table} where id <= (select coalesce(max(id), 0) from ${table}) - ${cap}`,
  );
}

export async function pruneAll(): Promise<void> {
  const conn = await openDb();
  if (conn === undefined) return;
  pruneTable(conn, "runs", MAX_RUNS);
  pruneTable(conn, "turns", MAX_TURNS);
  pruneTable(conn, "tool_calls", MAX_TOOL_CALLS);
  pruneTable(conn, "provider_requests", MAX_PROVIDER_REQUESTS);
}
