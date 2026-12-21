import { cacheMisses, type CacheMiss, type MissReason } from "./cache-misses.ts";
import type { DatabaseSync } from "node:sqlite";
import { silenceSqliteExperimentalWarning } from "../../../../../packages/runtime/src/sqlite-warning.ts";

/** One provider call as the stats keep it: what a trace row shows and what the rollups add up. */
export interface CallRecord {
  /** Names the call within its profile, so counting it twice changes nothing. */
  readonly key: string;
  readonly day: string;
  readonly finishedAt: number;
  readonly model: string | null;
  readonly provider: string;
  readonly outcome: string;
  /** Request sent to answer finished; `null` when the runtime did not time it. */
  readonly durationMs: number | null;
  /** Request sent to first answer text; `null` when nothing streamed in. */
  readonly ttftMs: number | null;
  /** First answer text to answer finished. */
  readonly genMs: number | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly cached: number | null;
  readonly cost: number | null;
  /** US dollars the cache reads saved against uncached input; `null` where the model has no price. */
  readonly saved: number | null;
}

export interface Percentiles {
  readonly n: number;
  readonly p50: number;
  readonly p90: number;
}

export interface SpeedRow extends Readonly<Record<"ttft" | "tps", Percentiles | null>> {
  readonly model: string | null;
}

export interface SpeedReport {
  readonly overall: SpeedRow;
  readonly models: readonly SpeedRow[];
  /** Output tokens over generation seconds across every counted call of the range, rollups included. */
  readonly meanTps: number | null;
}

export interface CacheRow {
  readonly model: string | null;
  readonly input: number;
  readonly cached: number;
  /** `null` when no call of this row had a priced model. */
  readonly saved: number | null;
  /** Calls that missed the cache in the range, by the reason read off the session's earlier calls; most first. */
  readonly misses: readonly CacheMiss[];
}

export interface ErrorGroup {
  readonly kind: string;
  readonly provider: string;
  readonly model: string | null;
  readonly count: number;
}

export interface TraceRow extends CallRecord {
  readonly tps: number | null;
}

const VERSION = 2;
const MODEL_NONE = "";

const SCHEMA = `
  CREATE TABLE stats_rollup (
    profile_id TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, provider TEXT NOT NULL,
    calls INTEGER NOT NULL, failed INTEGER NOT NULL, cancelled INTEGER NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, cost REAL NOT NULL,
    saved REAL NOT NULL, priced INTEGER NOT NULL, gen_ms INTEGER NOT NULL, gen_tokens INTEGER NOT NULL,
    PRIMARY KEY (profile_id, day, model, provider)
  ) STRICT;
  CREATE TABLE stats_call (
    profile_id TEXT NOT NULL, call_key TEXT NOT NULL, day TEXT NOT NULL, finished_at INTEGER NOT NULL,
    model TEXT NOT NULL, provider TEXT NOT NULL, outcome TEXT NOT NULL,
    duration_ms INTEGER, ttft_ms INTEGER, gen_ms INTEGER,
    input INTEGER, output INTEGER, cached INTEGER, cost REAL, saved REAL,
    PRIMARY KEY (profile_id, call_key)
  ) STRICT;
  CREATE INDEX stats_call_recent ON stats_call (profile_id, finished_at DESC);
`;

// Every call ever counted, apart from the trace rows that trimming and retention drop, so a receipt read again
// never adds to a rollup twice. A key is a few bytes; this stays small beside the traces.
const SEEN_SCHEMA = `
  CREATE TABLE IF NOT EXISTS stats_seen (
    profile_id TEXT NOT NULL, call_key TEXT NOT NULL, PRIMARY KEY (profile_id, call_key)
  ) STRICT, WITHOUT ROWID;
  INSERT OR IGNORE INTO stats_seen (profile_id, call_key) SELECT profile_id, call_key FROM stats_call;
`;

/** Nearest-rank percentiles of `values`; `null` for none. */
export function percentiles(values: readonly number[]): Percentiles | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q: number): number => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? 0;
  return { n: sorted.length, p50: at(0.5), p90: at(0.9) };
}

/** Output tokens per second over the generation window; `null` when either is missing or empty. */
export function tokensPerSecond(output: number | null, genMs: number | null): number | null {
  return output !== null && output > 0 && genMs !== null && genMs > 0
    ? output / (genMs / 1000)
    : null;
}

/** The first day kept when `keep` days end on `today`. */
export function floorDay(today: string, keep: number): string {
  const [year = 0, month = 1, day = 1] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - keep + 1)).toISOString().slice(0, 10);
}

type Row = Record<string, string | number | null>;
const num = (value: unknown): number => (typeof value === "number" ? value : 0);
const modelOf = (value: unknown): string | null =>
  typeof value === "string" && value !== MODEL_NONE ? value : null;

/**
 * The per-day, per-model rollups and recent call traces of the client's stats, in SQLite. Every row carries its profile and every read names one, so a
 * profile never sees another's figures.
 */
export class RollupStore {
  readonly #db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Opens `path` (or memory), creating or migrating the schema. */
  static open(path: string): RollupStore {
    silenceSqliteExperimentalWarning();
    const sqlite = process.getBuiltinModule("node:sqlite");
    const db = new sqlite.DatabaseSync(path, { timeout: 2000 });
    db.exec("PRAGMA journal_mode = WAL");
    const version = num(db.prepare("PRAGMA user_version").get()?.["user_version"]);
    if (version > VERSION) throw new Error("the stats database was written by a newer client");
    // Each step runs once, in order; a database from before this one is an empty file at version 0.
    const steps = [SCHEMA, SEEN_SCHEMA];
    if (version < VERSION) {
      db.exec("BEGIN");
      try {
        for (const step of steps.slice(version)) db.exec(step);
        db.exec(`PRAGMA user_version = ${VERSION}`);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    return new RollupStore(db);
  }

  close(): void {
    this.#db.close();
  }

  /**
   * Counts one call: a trace row, and its day's rollup. Returns false, changing nothing, when the
   * call was counted before, even if its trace row was trimmed or pruned since. Only the newest `traceLimit` trace rows are kept.
   */
  record(profile: string, call: CallRecord, traceLimit: number): boolean {
    const model = call.model ?? MODEL_NONE;
    this.#db.exec("BEGIN");
    try {
      const fresh = this.#db
        .prepare("INSERT OR IGNORE INTO stats_seen (profile_id, call_key) VALUES (?, ?)")
        .run(profile, call.key);
      if (Number(fresh.changes) === 0) {
        this.#db.exec("COMMIT");
        return false;
      }
      this.#db
        .prepare(
          `INSERT OR IGNORE INTO stats_call (profile_id, call_key, day, finished_at, model, provider, outcome,
             duration_ms, ttft_ms, gen_ms, input, output, cached, cost, saved)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          profile,
          call.key,
          call.day,
          call.finishedAt,
          model,
          call.provider,
          call.outcome,
          call.durationMs,
          call.ttftMs,
          call.genMs,
          call.input,
          call.output,
          call.cached,
          call.cost,
          call.saved,
        );
      const ok = call.outcome === "completed";
      // Only a finished answer that streamed in has a speed; a failed one never counts toward it.
      const speed = ok && call.ttftMs !== null ? tokensPerSecond(call.output, call.genMs) : null;
      this.#db
        .prepare(
          `INSERT INTO stats_rollup (profile_id, day, model, provider, calls, failed, cancelled, input, output,
             cached, cost, saved, priced, gen_ms, gen_tokens)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(profile_id, day, model, provider) DO UPDATE SET
             calls = calls + 1, failed = failed + excluded.failed, cancelled = cancelled + excluded.cancelled,
             input = input + excluded.input, output = output + excluded.output, cached = cached + excluded.cached,
             cost = cost + excluded.cost, saved = saved + excluded.saved, priced = priced + excluded.priced,
             gen_ms = gen_ms + excluded.gen_ms, gen_tokens = gen_tokens + excluded.gen_tokens`,
        )
        .run(
          profile,
          call.day,
          model,
          call.provider,
          call.outcome === "failed" ? 1 : 0,
          call.outcome === "cancelled" ? 1 : 0,
          call.input ?? 0,
          call.output ?? 0,
          call.cached ?? 0,
          call.cost ?? 0,
          call.saved ?? 0,
          call.saved === null ? 0 : 1,
          speed === null ? 0 : (call.genMs ?? 0),
          speed === null ? 0 : (call.output ?? 0),
        );
      this.#db
        .prepare(
          `DELETE FROM stats_call WHERE profile_id = ? AND call_key IN (
             SELECT call_key FROM stats_call WHERE profile_id = ? ORDER BY finished_at DESC, call_key LIMIT -1 OFFSET ?)`,
        )
        .run(profile, profile, traceLimit);
      this.#db.exec("COMMIT");
      return true;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Drops `profile`'s rollup and trace rows dated before `floor` (a `YYYY-MM-DD` day). */
  prune(profile: string, floor: string): void {
    this.#db
      .prepare("DELETE FROM stats_rollup WHERE profile_id = ? AND day < ?")
      .run(profile, floor);
    this.#db.prepare("DELETE FROM stats_call WHERE profile_id = ? AND day < ?").run(profile, floor);
  }

  /** TTFT and tokens per second of the answers that finished and streamed in, from `since` on. */
  speed(profile: string, since: string): SpeedReport {
    const rows = this.#db
      .prepare(
        `SELECT model, ttft_ms, output, gen_ms FROM stats_call
         WHERE profile_id = ? AND day >= ? AND outcome = 'completed' AND ttft_ms IS NOT NULL`,
      )
      .all(profile, since) as Row[];
    const rowOf = (model: string | null, from: readonly Row[]): SpeedRow => ({
      model,
      ttft: percentiles(from.map((row) => num(row["ttft_ms"]))),
      tps: percentiles(
        from.flatMap((row) => {
          const speed = tokensPerSecond(num(row["output"]), num(row["gen_ms"]));
          return speed === null ? [] : [speed];
        }),
      ),
    });
    const names = [...new Set(rows.map((row) => modelOf(row["model"])))];
    const total = this.#db
      .prepare(
        "SELECT SUM(gen_tokens) AS tokens, SUM(gen_ms) AS ms FROM stats_rollup WHERE profile_id = ? AND day >= ?",
      )
      .get(profile, since);
    const ms = num(total?.["ms"]);
    return {
      overall: rowOf(null, rows),
      models: names
        .map((name) =>
          rowOf(
            name,
            rows.filter((row) => modelOf(row["model"]) === name),
          ),
        )
        .toSorted((a, b) => (b.ttft?.n ?? 0) - (a.ttft?.n ?? 0)),
      meanTps: ms > 0 ? num(total?.["tokens"]) / (ms / 1000) : null,
    };
  }

  /** Cache misses of completed calls dated `since` on, per model, with the reason for each. */
  #misses(profile: string, since: string): Map<string, Map<MissReason, number>> {
    const rows = this.#db
      .prepare(
        `SELECT call_key, day, model, provider, finished_at, input, cached FROM stats_call
         WHERE profile_id = ? AND outcome = 'completed' AND input IS NOT NULL ORDER BY finished_at, call_key`,
      )
      .all(profile) as Row[];
    return cacheMisses(
      rows.map((row) => ({
        key: String(row["call_key"]),
        day: String(row["day"]),
        model: String(row["model"]),
        provider: String(row["provider"]),
        finishedAt: num(row["finished_at"]),
        input: num(row["input"]),
        cached: row["cached"] === null ? null : num(row["cached"]),
      })),
      since,
    );
  }

  /** Cached input and what it saved, per model, from `since` on; busiest first. */
  cache(profile: string, since: string): readonly CacheRow[] {
    const misses = this.#misses(profile, since);
    const rows = this.#db
      .prepare(
        `SELECT model, SUM(input) AS input, SUM(cached) AS cached, SUM(saved) AS saved, SUM(priced) AS priced
         FROM stats_rollup WHERE profile_id = ? AND day >= ? GROUP BY model ORDER BY SUM(cached) DESC`,
      )
      .all(profile, since) as Row[];
    return rows.map((row) => ({
      model: modelOf(row["model"]),
      input: num(row["input"]),
      cached: num(row["cached"]),
      saved: num(row["priced"]) > 0 ? num(row["saved"]) : null,
      misses: [...(misses.get(String(row["model"])) ?? [])]
        .map(([reason, count]) => ({ reason, count }))
        .toSorted((a, b) => b.count - a.count),
    }));
  }

  /** Failed and cancelled calls from `since` on, by kind, provider and model; most first. */
  errors(profile: string, since: string): readonly ErrorGroup[] {
    const rows = this.#db
      .prepare(
        `SELECT model, provider, SUM(failed) AS failed, SUM(cancelled) AS cancelled FROM stats_rollup
         WHERE profile_id = ? AND day >= ? GROUP BY model, provider HAVING SUM(failed) + SUM(cancelled) > 0`,
      )
      .all(profile, since) as Row[];
    return rows
      .flatMap((row) =>
        (["failed", "cancelled"] as const).flatMap((kind) =>
          num(row[kind]) > 0
            ? [
                {
                  kind,
                  provider: String(row["provider"]),
                  model: modelOf(row["model"]),
                  count: num(row[kind]),
                },
              ]
            : [],
        ),
      )
      .toSorted((a, b) => b.count - a.count);
  }

  /** The newest calls of `profile`, newest first; `failuresOnly` keeps only the ones that did not complete. */
  traces(profile: string, limit: number, failuresOnly = false): readonly TraceRow[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM stats_call WHERE profile_id = ? ${failuresOnly ? "AND outcome <> 'completed'" : ""}
         ORDER BY finished_at DESC, call_key LIMIT ?`,
      )
      .all(profile, limit) as Row[];
    return rows.map((row) => {
      const output = row["output"] === null ? null : num(row["output"]);
      const genMs = row["gen_ms"] === null ? null : num(row["gen_ms"]);
      const nullable = (key: string): number | null => (row[key] === null ? null : num(row[key]));
      return {
        key: String(row["call_key"]),
        day: String(row["day"]),
        finishedAt: num(row["finished_at"]),
        model: modelOf(row["model"]),
        provider: String(row["provider"]),
        outcome: String(row["outcome"]),
        durationMs: nullable("duration_ms"),
        ttftMs: nullable("ttft_ms"),
        genMs,
        input: nullable("input"),
        output,
        cached: nullable("cached"),
        cost: nullable("cost"),
        saved: nullable("saved"),
        tps:
          row["outcome"] === "completed" && row["ttft_ms"] !== null
            ? tokensPerSecond(output, genMs)
            : null,
      };
    });
  }
}
