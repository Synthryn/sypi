/**
 * sypi-memory/store: where vectors live.
 *
 * One interface, two backings. `SqliteVecStore` is the runtime default: a
 * single sqlite file with sqlite-vec's `vec0` virtual table doing cosine KNN
 * natively. `InMemoryStore` is a pure, dependency-free mirror used by tests and
 * as the fallback when a runtime cannot load `vec0` at all. Every record carries
 * a `namespace` (a project slug, or `"global"`) so one file serves every project
 * without leaking facts between them.
 *
 * The database comes from the package's own native seam (`natives.ts`), which
 * picks whichever driver the running runtime has and reports whether extensions
 * can be loaded on it. `openStore` is the only entry a caller should use: it
 * takes that answer and chooses the backing, returning the degradation as text
 * rather than throwing.
 */
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { openSqlite, selectNative, sqliteVecLibrary } from "./natives.ts";

type SqliteDatabase = Awaited<ReturnType<typeof openSqlite>>["db"];

/** Where a record came from, stamped once at write time. */
export interface MemorySource {
  /** Write path that created it: "manual" | "capture:*" | "dream". */
  trigger: string;
  /** Session that produced it, when known (the session file's basename). */
  sessionId?: string;
}

export interface MemoryRecord {
  id: string;
  namespace: string;
  text: string;
  createdAt: number;
  /**
   * Write-time importance in [0,1]. Absent on older records, which
   * the ranker treats as neutral, so older facts keep their prior ordering.
   */
  importance?: number;
  /** Provenance stamped at write time. Absent on older records. */
  source?: MemorySource;
}

export interface SearchHit extends MemoryRecord {
  /** Cosine similarity in [-1, 1]; higher is closer. */
  score: number;
}

export interface MemoryStore {
  add(record: MemoryRecord, vector: Float32Array): void;
  search(namespaces: readonly string[], vector: Float32Array, k: number): SearchHit[];
  forget(id: string, namespaces: readonly string[]): boolean;
  /** One record by id, across every namespace, or undefined (op:why). */
  get(id: string): MemoryRecord | undefined;
  list(namespace: string): MemoryRecord[];
  /** How many records live under any of these namespaces. */
  count(namespaces: readonly string[]): number;
  close(): void;
}

/** The `"global"` (cross-project) namespace label. */
export const GLOBAL_NAMESPACE = "global";

/** Owner identity returned only to the process that acquired a state lock. */
export type OwnerToken = string & { readonly __ownerToken: unique symbol };

interface OwnerLockRecord {
  ownerToken: string;
  pid: number;
  startedAt: number;
}

function isFsError(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code === code
  );
}

function safeOwnerToken(value: string): OwnerToken {
  if (value.length < 1 || value.length > 128 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("sypi-memory: invalid lock owner token");
  }
  return value as OwnerToken;
}

function newOwnerToken(): OwnerToken {
  return safeOwnerToken(randomUUID());
}

function ownerRecord(path: string): OwnerLockRecord | undefined {
  let names: string[];
  try {
    if (!statSync(path).isDirectory()) return undefined;
    names = readdirSync(path);
  } catch {
    return undefined;
  }
  for (const name of names) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(join(path, name), "utf8"));
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const record = parsed as Record<string, unknown>;
    if (
      record["ownerToken"] === name &&
      typeof record["pid"] === "number" &&
      typeof record["startedAt"] === "number"
    ) {
      return { ownerToken: name, pid: record["pid"], startedAt: record["startedAt"] };
    }
  }
  return undefined;
}

function createOwnerLock(path: string, now: number, ownerToken: OwnerToken): boolean {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (isFsError(error, "EEXIST")) return false;
    throw error;
  }
  try {
    writeFileSync(
      join(path, ownerToken),
      `${JSON.stringify({ ownerToken, pid: process.pid, startedAt: now })}\n`,
      { encoding: "utf8", flag: "wx", mode: 0o600 },
    );
    return true;
  } catch (error) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new Error(`sypi-memory: lock creation cleanup failed after ${String(error)}`, {
        cause: cleanupError,
      });
    }
    throw error;
  }
}

/**
 * Acquire a lock with an atomic `mkdir`. Stale takeover renames the old lock
 * before competing for a fresh directory, so only one contender can win.
 */
export function acquireOwnerLock(
  path: string,
  now: number,
  ttlMs: number,
  requestedToken?: string,
): OwnerToken | undefined {
  const ownerToken =
    requestedToken === undefined ? newOwnerToken() : safeOwnerToken(requestedToken);
  mkdirSync(dirname(path), { recursive: true });
  if (createOwnerLock(path, now, ownerToken)) return ownerToken;
  const existing = ownerRecord(path);
  if (existing !== undefined && now - existing.startedAt < ttlMs) return undefined;

  const stalePath = `${path}.stale-${ownerToken}`;
  try {
    renameSync(path, stalePath);
  } catch (error) {
    if (isFsError(error, "ENOENT") || isFsError(error, "EEXIST")) return undefined;
    throw error;
  }
  try {
    return createOwnerLock(path, now, ownerToken) ? ownerToken : undefined;
  } finally {
    rmSync(stalePath, { recursive: true, force: true });
  }
}

/** Release only the lock whose private owner token is supplied. */
export function releaseOwnerLock(path: string, ownerToken: OwnerToken): boolean {
  try {
    unlinkSync(join(path, ownerToken));
  } catch (error) {
    if (isFsError(error, "ENOENT")) return false;
    throw error;
  }
  try {
    rmdirSync(path);
    return true;
  } catch (error) {
    if (isFsError(error, "ENOENT") || isFsError(error, "ENOTEMPTY")) return false;
    throw error;
  }
}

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

  forget(id: string, namespaces: readonly string[]): boolean {
    const allowed = new Set(namespaces);
    const index = this.rows.findIndex(
      (row) => row.record.id === id && allowed.has(row.record.namespace),
    );
    if (index === -1) return false;
    this.rows.splice(index, 1);
    return true;
  }

  get(id: string): MemoryRecord | undefined {
    return this.rows.find((row) => row.record.id === id)?.record;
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

/** Like {@link asNumber} but a NULL/absent column reads back as `undefined`. */
function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return undefined;
}

/** Decode a stored source blob; any NULL/garbage collapses to `undefined`. */
function parseSource(value: unknown): MemorySource | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const trigger = (parsed as { trigger?: unknown }).trigger;
  if (typeof trigger !== "string") return undefined;
  const sessionId = (parsed as { sessionId?: unknown }).sessionId;
  return typeof sessionId === "string" ? { trigger, sessionId } : { trigger };
}

/** Build a record from a memories row, omitting the importance/source fields when NULL. */
function rowToRecord(row: Record<string, unknown>): MemoryRecord {
  const importance = asOptionalNumber(row["importance"]);
  const source = parseSource(row["source"]);
  return {
    id: asString(row["id"]),
    namespace: asString(row["namespace"]),
    text: asString(row["text"]),
    createdAt: asNumber(row["createdAt"]),
    ...(importance !== undefined ? { importance } : {}),
    ...(source !== undefined ? { source } : {}),
  };
}

/** Add the current optional columns if an older DB predates them. */
function ensureMemoryColumns(db: SqliteDatabase): void {
  const cols = db.prepare("pragma table_info(memories)").all();
  const names = new Set(cols.map((col) => asString((col as Record<string, unknown>)["name"])));
  if (!names.has("importance")) db.exec("alter table memories add column importance real");
  if (!names.has("source")) db.exec("alter table memories add column source text");
}

function validateDimension(dim: number): number {
  if (!Number.isSafeInteger(dim) || dim <= 0) {
    throw new Error("sypi-memory: vector dimension must be a positive safe integer");
  }
  return dim;
}

/** sqlite-vec backed store: native cosine KNN over a single file. */
export class SqliteVecStore implements MemoryStore {
  private readonly db: SqliteDatabase;
  private readonly dim: number;
  private readonly faults: SqliteVecStoreFaults;

  private constructor(db: SqliteDatabase, dim: number, faults: SqliteVecStoreFaults) {
    this.db = db;
    this.dim = dim;
    this.faults = faults;
  }

  /** Open (or create) the store at `path`. Throws if sqlite-vec can't load. */
  static async open(
    path: string,
    dim: number,
    faults: SqliteVecStoreFaults = {},
  ): Promise<SqliteVecStore> {
    const safeDim = validateDimension(dim);
    const handle = await openSqlite(path);
    const library = handle.extensions ? await sqliteVecLibrary() : undefined;
    if (library === undefined) {
      handle.db.close();
      throw new Error("vec0 cannot be loaded on this runtime");
    }
    const db = handle.db;
    db.loadExtension(library);
    // One statement per call: the driver behind `exec` runs only the first.
    db.exec(`create table if not exists memories(
        rowid integer primary key autoincrement,
        id text unique not null,
        namespace text not null,
        text text not null,
        created_at integer not null,
        importance real,
        source text
      )`);
    db.exec("create index if not exists memories_ns on memories(namespace)");
    db.exec(`create virtual table if not exists vec_memories using vec0(
        embedding float[${safeDim}] distance_metric=cosine
      )`);
    // Back-compat: an older DB created before these columns has the memories table already, so
    // `create table if not exists` above is a no-op: add the new columns here.
    ensureMemoryColumns(db);
    return new SqliteVecStore(db, safeDim, faults);
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec("begin immediate");
    try {
      const result = operation();
      this.db.exec("commit");
      return result;
    } catch (error) {
      try {
        this.db.exec("rollback");
      } catch (rollbackError) {
        throw new Error(`sypi-memory: transaction rollback failed after ${String(error)}`, {
          cause: rollbackError,
        });
      }
      throw error;
    }
  }

  add(record: MemoryRecord, vector: Float32Array): void {
    if (vector.length !== this.dim) {
      throw new Error(`vector width ${vector.length} != store dim ${this.dim}`);
    }
    const importance = record.importance ?? null;
    const source = record.source === undefined ? null : JSON.stringify(record.source);
    this.transaction(() => {
      const info = this.db
        .prepare(
          "insert into memories(id, namespace, text, created_at, importance, source) values (?, ?, ?, ?, ?, ?)",
        )
        .run(record.id, record.namespace, record.text, record.createdAt, importance, source);
      this.faults.afterMetadataMutation?.("add");
      // vec0 rowids must bind as INTEGER; a JS number binds as REAL and is
      // rejected, so coerce to BigInt.
      this.db
        .prepare("insert into vec_memories(rowid, embedding) values (?, ?)")
        .run(BigInt(info.lastInsertRowid), floatBlob(vector));
    });
  }

  search(namespaces: readonly string[], vector: Float32Array, k: number): SearchHit[] {
    if (k <= 0 || namespaces.length === 0) return [];
    // KNN filters before the namespace join, so overfetch then filter in JS.
    const candidates = Math.max(k * 8, 64);
    const rows = this.db
      .prepare(
        `select m.id as id, m.namespace as namespace, m.text as text,
                m.created_at as createdAt, m.importance as importance,
                m.source as source, v.distance as distance
         from vec_memories v
         join memories m on m.rowid = v.rowid
         where v.embedding match ? and k = ?
         order by v.distance`,
      )
      .all(floatBlob(vector), candidates);
    const wanted = new Set(namespaces);
    return rows
      .map((row) => ({
        ...rowToRecord(row as Record<string, unknown>),
        score: 1 - asNumber((row as Record<string, unknown>)["distance"]),
      }))
      .filter((hit) => wanted.has(hit.namespace))
      .slice(0, k);
  }

  forget(id: string, namespaces: readonly string[]): boolean {
    if (namespaces.length === 0) return false;
    const placeholders = namespaces.map(() => "?").join(", ");
    return this.transaction(() => {
      const row = this.db
        .prepare(`select rowid from memories where id = ? and namespace in (${placeholders})`)
        .get(id, ...namespaces);
      if (row === undefined) return false;
      const rowid = row["rowid"];
      if (typeof rowid !== "number" && typeof rowid !== "bigint") return false;
      this.db
        .prepare(`delete from memories where id = ? and namespace in (${placeholders})`)
        .run(id, ...namespaces);
      this.faults.afterMetadataMutation?.("forget");
      this.db.prepare("delete from vec_memories where rowid = ?").run(BigInt(rowid));
      return true;
    });
  }

  get(id: string): MemoryRecord | undefined {
    const row = this.db
      .prepare(
        `select id, namespace, text, created_at as createdAt, importance, source
         from memories where id = ?`,
      )
      .get(id);
    return row === undefined ? undefined : rowToRecord(row as Record<string, unknown>);
  }

  list(namespace: string): MemoryRecord[] {
    const rows = this.db
      .prepare(
        `select id, namespace, text, created_at as createdAt, importance, source
         from memories where namespace = ? order by created_at desc, rowid desc`,
      )
      .all(namespace);
    return rows.map((row) => rowToRecord(row as Record<string, unknown>));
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

/** Deterministic transaction interruption used by hermetic fault tests. */
export interface SqliteVecStoreFaults {
  afterMetadataMutation?: (operation: "add" | "forget") => void;
}

/** A store, plus the one line to show a user when it is not the one intended. */
export interface OpenedStore {
  readonly store: MemoryStore;
  /** Absent when the durable store opened; otherwise what was lost, and why. */
  readonly notice?: string;
}

/**
 * Open the durable store, or the in-memory one with the reason attached. Never
 * throws: a runtime that cannot load `vec0` still gets working recall for the
 * session, which is a smaller loss than a memory feature that refuses to start.
 */
export async function openStore(path: string, dim: number): Promise<OpenedStore> {
  try {
    return { store: await SqliteVecStore.open(path, dim) };
  } catch {
    const { probe, notice } = await selectNative("sqlite-vec");
    const line =
      notice ?? "natives: vector search unavailable - notes are kept for this session only";
    return { store: new InMemoryStore(), notice: `${line} (${probe.detail ?? "no detail"})` };
  }
}
