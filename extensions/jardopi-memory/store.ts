/**
 * jardopi-memory/store — where vectors live.
 *
 * One interface, two backings. `SqliteVecStore` is the runtime default: a
 * single sqlite file (via the built-in `node:sqlite`) with sqlite-vec's `vec0`
 * virtual table doing cosine KNN natively. `InMemoryStore` is a pure, dependency
 * -free mirror used by tests and as a safety net. Every record carries a
 * `namespace` (a project slug, or `"global"`) so one file serves every project
 * without leaking facts between them.
 */
import { DatabaseSync } from "node:sqlite";
import { load as loadSqliteVec } from "sqlite-vec";

export interface MemoryRecord {
  id: string;
  namespace: string;
  text: string;
  createdAt: number;
}

export interface SearchHit extends MemoryRecord {
  /** Cosine similarity in [-1, 1]; higher is closer. */
  score: number;
}

export interface MemoryStore {
  add(record: MemoryRecord, vector: Float32Array): void;
  search(namespaces: readonly string[], vector: Float32Array, k: number): SearchHit[];
  forget(id: string): boolean;
  list(namespace: string): MemoryRecord[];
  /** How many records live under any of these namespaces. */
  count(namespaces: readonly string[]): number;
  close(): void;
}

/** The `"global"` (cross-project) namespace label. */
export const GLOBAL_NAMESPACE = "global";

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Pure in-memory store: cosine over a flat array. Test + fallback backing. */
export class InMemoryStore implements MemoryStore {
  private readonly rows: Array<{ record: MemoryRecord; vector: Float32Array }> = [];

  add(record: MemoryRecord, vector: Float32Array): void {
    this.rows.push({ record, vector });
  }

  search(namespaces: readonly string[], vector: Float32Array, k: number): SearchHit[] {
    const set = new Set(namespaces);
    return this.rows
      .filter((row) => set.has(row.record.namespace))
      .map((row) => ({ ...row.record, score: cosine(vector, row.vector) }))
      .toSorted((a, b) => b.score - a.score)
      .slice(0, Math.max(0, k));
  }

  forget(id: string): boolean {
    const index = this.rows.findIndex((row) => row.record.id === id);
    if (index === -1) return false;
    this.rows.splice(index, 1);
    return true;
  }

  list(namespace: string): MemoryRecord[] {
    return this.rows
      .filter((row) => row.record.namespace === namespace)
      .map((row) => row.record)
      .toSorted((a, b) => b.createdAt - a.createdAt);
  }

  count(namespaces: readonly string[]): number {
    const set = new Set(namespaces);
    return this.rows.filter((row) => set.has(row.record.namespace)).length;
  }

  close(): void {
    this.rows.length = 0;
  }
}

function floatBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

/** sqlite-vec backed store: native cosine KNN over a single file. */
export class SqliteVecStore implements MemoryStore {
  private constructor(
    private readonly db: DatabaseSync,
    private readonly dim: number,
  ) {}

  /** Open (or create) the store at `path`. Throws if sqlite-vec can't load. */
  static open(path: string, dim: number): SqliteVecStore {
    const db = new DatabaseSync(path, { allowExtension: true });
    loadSqliteVec(db);
    db.exec(`
      create table if not exists memories(
        rowid integer primary key autoincrement,
        id text unique not null,
        namespace text not null,
        text text not null,
        created_at integer not null
      );
      create index if not exists memories_ns on memories(namespace);
      create virtual table if not exists vec_memories using vec0(
        embedding float[${dim}] distance_metric=cosine
      );
    `);
    return new SqliteVecStore(db, dim);
  }

  add(record: MemoryRecord, vector: Float32Array): void {
    if (vector.length !== this.dim) {
      throw new Error(`vector width ${vector.length} != store dim ${this.dim}`);
    }
    const info = this.db
      .prepare("insert into memories(id, namespace, text, created_at) values (?, ?, ?, ?)")
      .run(record.id, record.namespace, record.text, record.createdAt);
    // vec0 rowids must bind as INTEGER; a JS number binds as REAL and is
    // rejected, so coerce to BigInt.
    this.db
      .prepare("insert into vec_memories(rowid, embedding) values (?, ?)")
      .run(BigInt(info.lastInsertRowid), floatBlob(vector));
  }

  search(namespaces: readonly string[], vector: Float32Array, k: number): SearchHit[] {
    if (k <= 0 || namespaces.length === 0) return [];
    // KNN filters before the namespace join, so overfetch then filter in JS.
    const candidates = Math.max(k * 8, 64);
    const rows = this.db
      .prepare(
        `select m.id as id, m.namespace as namespace, m.text as text,
                m.created_at as createdAt, v.distance as distance
         from vec_memories v
         join memories m on m.rowid = v.rowid
         where v.embedding match ? and k = ?
         order by v.distance`,
      )
      .all(floatBlob(vector), candidates);
    const wanted = new Set(namespaces);
    return rows
      .map((row) => ({
        id: asString(row["id"]),
        namespace: asString(row["namespace"]),
        text: asString(row["text"]),
        createdAt: asNumber(row["createdAt"]),
        score: 1 - asNumber(row["distance"]),
      }))
      .filter((hit) => wanted.has(hit.namespace))
      .slice(0, k);
  }

  forget(id: string): boolean {
    const row = this.db.prepare("select rowid from memories where id = ?").get(id);
    if (row === undefined) return false;
    const rowid = row["rowid"];
    this.db.prepare("delete from memories where id = ?").run(id);
    if (typeof rowid === "number" || typeof rowid === "bigint") {
      this.db.prepare("delete from vec_memories where rowid = ?").run(BigInt(rowid));
    }
    return true;
  }

  list(namespace: string): MemoryRecord[] {
    const rows = this.db
      .prepare(
        `select id, namespace, text, created_at as createdAt
         from memories where namespace = ? order by created_at desc`,
      )
      .all(namespace);
    return rows.map((row) => ({
      id: asString(row["id"]),
      namespace: asString(row["namespace"]),
      text: asString(row["text"]),
      createdAt: asNumber(row["createdAt"]),
    }));
  }

  count(namespaces: readonly string[]): number {
    if (namespaces.length === 0) return 0;
    const placeholders = namespaces.map(() => "?").join(", ");
    const row = this.db
      .prepare(`select count(*) as n from memories where namespace in (${placeholders})`)
      .get(...namespaces);
    return row === undefined ? 0 : asNumber(row["n"]);
  }

  close(): void {
    this.db.close();
  }
}
