import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";
import { openSqlite } from "./sqlite.js";

export const MAX_RUNS = 2_000;
export const MAX_TURNS = 20_000;
export const MAX_TOOL_CALLS = 50_000;
export const MAX_PROVIDER_REQUESTS = 50_000;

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
  "create index if not exists runs_started on runs(started_at)",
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
  "create index if not exists turns_run on turns(run_id)",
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
  "create index if not exists tool_calls_run on tool_calls(run_id)",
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
  "create index if not exists provider_requests_run on provider_requests(run_id)",
];

let db;
let opening;

const PRUNE_SQL = {
  runs: "delete from runs where id <= (select coalesce(max(id), 0) from runs) - ?",
  turns: "delete from turns where id <= (select coalesce(max(id), 0) from turns) - ?",
  tool_calls:
    "delete from tool_calls where id <= (select coalesce(max(id), 0) from tool_calls) - ?",
  provider_requests:
    "delete from provider_requests where id <= (select coalesce(max(id), 0) from provider_requests) - ?",
};

async function openDb() {
  if (opening !== undefined) return opening;
  opening = (async () => {
    try {
      const handle = await openSqlite(join(extensionStateDir("telemetry"), "telemetry.db"));
      if (handle === undefined) return undefined;
      for (const statement of SCHEMA) handle.exec(statement);
      db = handle;
      return db;
    } catch {
      return undefined;
    }
  })();
  return opening;
}

export function resetTelemetryDb() {
  try {
    db?.close();
  } catch {
    // Database can be gone after an interrupted test cleanup.
  }
  db = undefined;
  opening = undefined;
}

export async function insertRun(run) {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(`insert into runs(run_id, session_id, cwd, started_at, provider, model)
    values (?, ?, ?, ?, ?, ?)`)
    .run(run.runId, run.sessionId, run.cwd, run.startedAt, run.provider ?? null, run.model ?? null);
}

export async function finishRun(run) {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(`update runs set ended_at = ?, turn_count = ?, tool_call_count = ?, cost_usd = ?,
    input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ? where run_id = ?`)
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

export async function insertTurn(turn) {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(`insert into turns(run_id, turn_index, started_at, ended_at, latency_ms, provider, model,
    cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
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

export async function insertToolCall(call) {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(`insert into tool_calls(run_id, turn_index, tool_call_id, tool_name, started_at, ended_at,
    latency_ms, is_error) values (?, ?, ?, ?, ?, ?, ?, ?)`)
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

export async function insertProviderRequest(request) {
  const conn = await openDb();
  if (conn === undefined) return;
  conn
    .prepare(`insert into provider_requests(run_id, started_at, ended_at, latency_ms, status, provider, model)
    values (?, ?, ?, ?, ?, ?, ?)`)
    .run(
      request.runId ?? null,
      request.startedAt,
      request.endedAt,
      request.latencyMs,
      request.status ?? null,
      request.provider ?? null,
      request.model ?? null,
    );
}

function pruneTable(conn, table, cap) {
  conn.prepare(PRUNE_SQL[table]).run(cap);
}

export async function pruneAll() {
  const conn = await openDb();
  if (conn === undefined) return;
  pruneTable(conn, "runs", MAX_RUNS);
  pruneTable(conn, "turns", MAX_TURNS);
  pruneTable(conn, "tool_calls", MAX_TOOL_CALLS);
  pruneTable(conn, "provider_requests", MAX_PROVIDER_REQUESTS);
}
