import { join, resolve } from "node:path";
import { stateDir } from "./paths.ts";
import { openSqlite, type SqliteDatabase, type SqliteHandle } from "./sqlite.ts";

export const MAX_TELEMETRY_RUNS = 2_000;
export const MAX_TELEMETRY_TURNS = 20_000;
export const MAX_TELEMETRY_TOOL_CALLS = 50_000;
export const MAX_TELEMETRY_PROVIDER_REQUESTS = 50_000;

/** Stable local telemetry database path without creating product state. */
export function localTelemetryDatabasePath(agentDir: string): string {
  return join(resolve(agentDir), "telemetry", "telemetry.db");
}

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
] as const;

const PRUNE_SQL = {
  runs: "delete from runs where id <= (select coalesce(max(id), 0) from runs) - ?",
  turns: "delete from turns where id <= (select coalesce(max(id), 0) from turns) - ?",
  toolCalls: "delete from tool_calls where id <= (select coalesce(max(id), 0) from tool_calls) - ?",
  providerRequests:
    "delete from provider_requests where id <= (select coalesce(max(id), 0) from provider_requests) - ?",
} as const;

export interface LocalTelemetryRunStart {
  readonly runId: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly startedAt: number;
  readonly provider?: string;
  readonly model?: string;
}

export interface LocalTelemetryRunFinish {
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

export interface LocalTelemetryTurn {
  readonly runId: string;
  readonly turnIndex: number;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly latencyMs: number;
  readonly provider?: string;
  readonly model?: string;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface LocalTelemetryToolCall {
  readonly runId: string;
  readonly turnIndex?: number;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly latencyMs: number;
  readonly isError: boolean;
}

export interface LocalTelemetryProviderRequest {
  readonly runId?: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly latencyMs: number;
  readonly status?: number;
  readonly provider?: string;
  readonly model?: string;
}

export interface LocalTelemetryStoreOptions {
  readonly agentDir: string;
  readonly open?: (path: string) => Promise<SqliteHandle>;
}

/** Lazy SQLite store for local run metrics. Callers own fail-open reporting. */
export class LocalTelemetryStore {
  readonly #agentDir: string;
  readonly #open: (path: string) => Promise<SqliteHandle>;
  #database: SqliteDatabase | undefined;
  #opening: Promise<SqliteDatabase> | undefined;

  constructor(options: LocalTelemetryStoreOptions) {
    this.#agentDir = options.agentDir;
    this.#open = options.open ?? openSqlite;
  }

  async insertRun(run: LocalTelemetryRunStart): Promise<void> {
    const connection = await this.#connection();
    connection
      .prepare(`insert into runs(run_id, session_id, cwd, started_at, provider, model)
      values (?, ?, ?, ?, ?, ?)`)
      .run(
        run.runId,
        run.sessionId,
        run.cwd,
        run.startedAt,
        run.provider ?? null,
        run.model ?? null,
      );
  }

  async finishRun(run: LocalTelemetryRunFinish): Promise<void> {
    const connection = await this.#connection();
    connection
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

  async insertTurn(turn: LocalTelemetryTurn): Promise<void> {
    const connection = await this.#connection();
    connection
      .prepare(`insert into turns(run_id, turn_index, started_at, ended_at, latency_ms, provider, model,
      cost_usd, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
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

  async insertToolCall(call: LocalTelemetryToolCall): Promise<void> {
    const connection = await this.#connection();
    connection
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

  async insertProviderRequest(request: LocalTelemetryProviderRequest): Promise<void> {
    const connection = await this.#connection();
    connection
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

  async prune(): Promise<void> {
    const connection = await this.#connection();
    connection.prepare(PRUNE_SQL.runs).run(MAX_TELEMETRY_RUNS);
    connection.prepare(PRUNE_SQL.turns).run(MAX_TELEMETRY_TURNS);
    connection.prepare(PRUNE_SQL.toolCalls).run(MAX_TELEMETRY_TOOL_CALLS);
    connection.prepare(PRUNE_SQL.providerRequests).run(MAX_TELEMETRY_PROVIDER_REQUESTS);
  }

  close(): void {
    this.#database?.close();
    this.#database = undefined;
    this.#opening = undefined;
  }

  async #connection(): Promise<SqliteDatabase> {
    if (this.#database !== undefined) return this.#database;
    this.#opening ??= this.#openDatabase();
    return this.#opening;
  }

  async #openDatabase(): Promise<SqliteDatabase> {
    stateDir("telemetry", this.#agentDir);
    const path = localTelemetryDatabasePath(this.#agentDir);
    const handle = await this.#open(path);
    handle.db.exec("pragma busy_timeout = 5000");
    handle.db.exec("pragma journal_mode = WAL");
    for (const statement of SCHEMA) handle.db.exec(statement);
    this.#database = handle.db;
    return handle.db;
  }
}
