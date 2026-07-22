/**
 * jardopi-telemetry/store — the SQLite sink (T-332).
 *
 * Four tables — runs, turns, tool_calls, provider_requests — recording
 * cost/latency over time. SQLite comes from the built-in `node:sqlite`, the
 * same zero-dependency approach jardopi-memory and jardopi-toolresult already
 * use (L7: no new runtime dependency). Fails OPEN on an unavailable DB: every
 * insert becomes a silent no-op rather than crashing a hook (telemetry must
 * never be the reason a turn fails), mirroring toolresult/fts.ts's
 * `dbUnavailable` guard.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

/**
 * Bounded growth (row-cap prune, not age-based — a fixed cap is O(1) to
 * enforce via a rowid comparison and bounds worst-case DB size regardless of
 * how long jardopi has been running). Each row is well under 200 bytes, so
 * these caps land the DB in the low tens of MB at worst. Raise them if you
 * want a longer queryable history.
 */
export const MAX_RUNS = 2_000;
export const MAX_TURNS = 20_000;
export const MAX_TOOL_CALLS = 50_000;
export const MAX_PROVIDER_REQUESTS = 50_000;

let db: DatabaseSync | undefined;
let dbUnavailable = false;

function openDb(): DatabaseSync | undefined {
  if (dbUnavailable) return undefined;
  if (db !== undefined) return db;
  try {
    const path = join(stateDir("telemetry"), "telemetry.db");
    const opened = new DatabaseSync(path);
    opened.exec(`
      create table if not exists runs(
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
      );
      create index if not exists runs_started on runs(started_at);

      create table if not exists turns(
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
      );
      create index if not exists turns_run on turns(run_id);

      create table if not exists tool_calls(
        id integer primary key autoincrement,
        run_id text not null,
        turn_index integer,
        tool_call_id text not null,
        tool_name text not null,
        started_at integer not null,
        ended_at integer not null,
        latency_ms integer not null,
        is_error integer not null default 0
      );
      create index if not exists tool_calls_run on tool_calls(run_id);

      create table if not exists provider_requests(
        id integer primary key autoincrement,
        run_id text,
        started_at integer not null,
        ended_at integer not null,
        latency_ms integer not null,
        status integer,
        provider text,
        model text
      );
      create index if not exists provider_requests_run on provider_requests(run_id);
    `);
    db = opened;
    return opened;
  } catch {
    dbUnavailable = true; // no node:sqlite on this host — recording stays a no-op
    return undefined;
  }
}

/** Drop the cached handle (tests, so a fresh temp home opens a fresh DB). */
export function resetTelemetryDb(): void {
  if (db !== undefined) {
    try {
      db.close();
    } catch {
      // already closed / vanished — nothing to release
    }
  }
  db = undefined;
  dbUnavailable = false;
}

export interface RunStart {
  readonly runId: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly startedAt: number;
  readonly provider: string | undefined;
  readonly model: string | undefined;
}

export function insertRun(run: RunStart): void {
  const conn = openDb();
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

export function finishRun(run: RunFinish): void {
  const conn = openDb();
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

export function insertTurn(turn: TurnRecord): void {
  const conn = openDb();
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

export function insertToolCall(call: ToolCallRecord): void {
  const conn = openDb();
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

export function insertProviderRequest(req: ProviderRequestRecord): void {
  const conn = openDb();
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
function pruneTable(conn: DatabaseSync, table: string, cap: number): void {
  conn.exec(
    `delete from ${table} where id <= (select coalesce(max(id), 0) from ${table}) - ${cap}`,
  );
}

/**
 * Prune all four tables to their caps. Cheap (an indexed rowid comparison, no
 * subquery materialization) — safe to call once per `session_start`.
 */
export function pruneAll(): void {
  const conn = openDb();
  if (conn === undefined) return;
  pruneTable(conn, "runs", MAX_RUNS);
  pruneTable(conn, "turns", MAX_TURNS);
  pruneTable(conn, "tool_calls", MAX_TOOL_CALLS);
  pruneTable(conn, "provider_requests", MAX_PROVIDER_REQUESTS);
}
