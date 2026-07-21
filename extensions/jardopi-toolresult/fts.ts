/**
 * jardopi-toolresult/fts — retrieval-based overflow index (T-323).
 *
 * A genuinely huge tool result is blind-truncated only as a last resort. Above a
 * size threshold its full text is ALSO indexed line-by-line into a SQLite FTS5
 * table, so the model can query it (`unfold op:"search"|"get"|"export"`) instead
 * of being handed a lossy head+tail. The condensed preview + unfold marker stay
 * the visible result; the index is a side channel the marker advertises.
 *
 * SQLite comes from the built-in `node:sqlite` (Node ≥ 22.5; verified with FTS5
 * on the Node 26 host) — the SAME zero-dependency approach jardopi-memory already
 * uses, so no runtime dependency is added (L7: only memory carries runtime deps).
 * FTS5 (not sqlite-vec) is right here: the model queries with literal tokens from
 * the output it just saw, so lexical match beats embeddings and needs no model.
 *
 * Everything fails OPEN to the deterministic truncation: if the DB can't open or a
 * query errors, the caller falls back to the head+tail it already produced. This
 * is also the seam T-294's review-diff feed will index into later — it only needs
 * `indexOriginal` + the search/get surface, no checkpoint wiring here.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { stateDir } from "../../core/index.ts";

/**
 * Only originals at least this many chars long are indexed. Retrieval overflow
 * pays off on large read-heavy output; on a marginally-oversized result the index
 * round-trip can cost more than the deterministic truncation already carries
 * (the benchmarked read-heavy one-shot caveat), so indexing is opt-in by size.
 */
export const INDEX_MIN_CHARS = 20_000;

let db: DatabaseSync | undefined;
let dbUnavailable = false;

/** Open (once) the FTS index DB, or return undefined if node:sqlite/FTS5 is unavailable. */
function openDb(): DatabaseSync | undefined {
  if (dbUnavailable) return undefined;
  if (db !== undefined) return db;
  try {
    const path = join(stateDir("toolresult"), "index.db");
    const opened = new DatabaseSync(path);
    // `line` is full-text indexed; stub + lineno are stored but unindexed (we
    // filter/scan by them, never search them).
    opened.exec(
      "create virtual table if not exists tr_lines using fts5(line, stub unindexed, lineno unindexed);",
    );
    db = opened;
    return opened;
  } catch {
    dbUnavailable = true; // no sqlite / no FTS5 → deterministic truncation only
    return undefined;
  }
}

/** Drop the cached handle (tests, so a fresh temp home opens a fresh DB). */
export function resetIndex(): void {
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

function asInt(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

function asStr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Index `text`'s lines under `stubId`, returning the line count (so the marker can
 * cite it) or undefined when indexing is unavailable. Content-addressed and
 * idempotent: a stub already present (same content hash ⇒ same lines) is left as-is.
 */
export function indexOriginal(stubId: string, text: string): number | undefined {
  const conn = openDb();
  if (conn === undefined) return undefined;
  try {
    const existing = conn.prepare("select count(*) as n from tr_lines where stub = ?").get(stubId);
    const already = existing === undefined ? 0 : asInt((existing as Record<string, unknown>)["n"]);
    if (already > 0) return already; // same content hash ⇒ already indexed
    const lines = text.split("\n");
    const insert = conn.prepare("insert into tr_lines(line, stub, lineno) values (?, ?, ?)");
    conn.exec("begin");
    try {
      for (let i = 0; i < lines.length; i += 1) {
        insert.run(lines[i] ?? "", stubId, i + 1);
      }
      conn.exec("commit");
    } catch (error) {
      conn.exec("rollback");
      throw error;
    }
    return lines.length;
  } catch {
    return undefined;
  }
}

/** One FTS match: the matched line and its 1-based number in the original. */
export interface FtsHit {
  readonly lineno: number;
  readonly line: string;
}

/**
 * Turn a raw user query into a safe FTS5 MATCH expression: each whitespace token
 * becomes a quoted phrase (internal quotes doubled), joined by space (implicit
 * AND). Quoting fences off FTS5 operator syntax so a stray `*`/`(`/`:` in the
 * query can never become a syntax error or an injection.
 */
function toMatchExpr(query: string): string {
  return query
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" ");
}

/**
 * Search the indexed lines of `stubId`, best matches first. Returns undefined when
 * the index is unavailable (caller falls back), an empty array when there are no
 * matches, and never throws on a malformed query (the tokens are quoted).
 */
export function searchIndexed(stubId: string, query: string, limit: number): FtsHit[] | undefined {
  const conn = openDb();
  if (conn === undefined) return undefined;
  const expr = toMatchExpr(query);
  if (expr === "") return [];
  try {
    const rows = conn
      .prepare(
        "select lineno, line from tr_lines where line match ? and stub = ? order by rank limit ?",
      )
      .all(expr, stubId, limit);
    return rows.map((row) => {
      const record = row as Record<string, unknown>;
      return { lineno: asInt(record["lineno"]), line: asStr(record["line"]) };
    });
  } catch {
    return [];
  }
}
