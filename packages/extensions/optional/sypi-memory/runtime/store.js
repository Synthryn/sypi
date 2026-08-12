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
import { openSqlite, selectNative, sqliteVecLibrary } from "./natives.js";
/** The `"global"` (cross-project) namespace label. */
export const GLOBAL_NAMESPACE = "global";
function cosine(a, b) {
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
export class InMemoryStore {
  rows = [];
  add(record, vector) {
    this.rows.push({ record, vector });
  }
  search(namespaces, vector, k) {
    const set = new Set(namespaces);
    return this.rows
      .filter((row) => set.has(row.record.namespace))
      .map((row) => ({ ...row.record, score: cosine(vector, row.vector) }))
      .toSorted((a, b) => b.score - a.score)
      .slice(0, Math.max(0, k));
  }
  forget(id) {
    const index = this.rows.findIndex((row) => row.record.id === id);
    if (index === -1) return false;
    this.rows.splice(index, 1);
    return true;
  }
  get(id) {
    return this.rows.find((row) => row.record.id === id)?.record;
  }
  list(namespace) {
    return this.rows
      .filter((row) => row.record.namespace === namespace)
      .map((row) => row.record)
      .toSorted((a, b) => b.createdAt - a.createdAt);
  }
  count(namespaces) {
    const set = new Set(namespaces);
    return this.rows.filter((row) => set.has(row.record.namespace)).length;
  }
  close() {
    this.rows.length = 0;
  }
}
function floatBlob(vector) {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}
function asString(value) {
  return typeof value === "string" ? value : "";
}
function asNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}
/** Like {@link asNumber} but a NULL/absent column reads back as `undefined`. */
function asOptionalNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return undefined;
}
/** Decode a stored source blob; any NULL/garbage collapses to `undefined`. */
function parseSource(value) {
  if (typeof value !== "string" || value === "") return undefined;
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const trigger = parsed.trigger;
  if (typeof trigger !== "string") return undefined;
  const sessionId = parsed.sessionId;
  return typeof sessionId === "string" ? { trigger, sessionId } : { trigger };
}
/** Build a record from a memories row, omitting the importance/source fields when NULL. */
function rowToRecord(row) {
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
function ensureMemoryColumns(db) {
  const cols = db.prepare("pragma table_info(memories)").all();
  const names = new Set(cols.map((col) => asString(col["name"])));
  if (!names.has("importance")) db.exec("alter table memories add column importance real");
  if (!names.has("source")) db.exec("alter table memories add column source text");
}
function validateDimension(dim) {
  if (!Number.isSafeInteger(dim) || dim <= 0) {
    throw new Error("sypi-memory: vector dimension must be a positive safe integer");
  }
  return dim;
}
/** sqlite-vec backed store: native cosine KNN over a single file. */
export class SqliteVecStore {
  db;
  dim;
  constructor(db, dim) {
    this.db = db;
    this.dim = dim;
  }
  /** Open (or create) the store at `path`. Throws if sqlite-vec can't load. */
  static async open(path, dim) {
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
    return new SqliteVecStore(db, safeDim);
  }
  add(record, vector) {
    if (vector.length !== this.dim) {
      throw new Error(`vector width ${vector.length} != store dim ${this.dim}`);
    }
    const importance = record.importance ?? null;
    const source = record.source === undefined ? null : JSON.stringify(record.source);
    const info = this.db
      .prepare(
        "insert into memories(id, namespace, text, created_at, importance, source) values (?, ?, ?, ?, ?, ?)",
      )
      .run(record.id, record.namespace, record.text, record.createdAt, importance, source);
    // vec0 rowids must bind as INTEGER; a JS number binds as REAL and is
    // rejected, so coerce to BigInt.
    this.db
      .prepare("insert into vec_memories(rowid, embedding) values (?, ?)")
      .run(BigInt(info.lastInsertRowid), floatBlob(vector));
  }
  search(namespaces, vector, k) {
    if (k <= 0 || namespaces.length === 0) return [];
    // KNN filters before the namespace join, so overfetch then filter in JS.
    const candidates = Math.max(k * 8, 64);
    const rows = this.db
      .prepare(`select m.id as id, m.namespace as namespace, m.text as text,
                m.created_at as createdAt, m.importance as importance,
                m.source as source, v.distance as distance
         from vec_memories v
         join memories m on m.rowid = v.rowid
         where v.embedding match ? and k = ?
         order by v.distance`)
      .all(floatBlob(vector), candidates);
    const wanted = new Set(namespaces);
    return rows
      .map((row) => ({
        ...rowToRecord(row),
        score: 1 - asNumber(row["distance"]),
      }))
      .filter((hit) => wanted.has(hit.namespace))
      .slice(0, k);
  }
  forget(id) {
    const row = this.db.prepare("select rowid from memories where id = ?").get(id);
    if (row === undefined) return false;
    const rowid = row["rowid"];
    this.db.prepare("delete from memories where id = ?").run(id);
    if (typeof rowid === "number" || typeof rowid === "bigint") {
      this.db.prepare("delete from vec_memories where rowid = ?").run(BigInt(rowid));
    }
    return true;
  }
  get(id) {
    const row = this.db
      .prepare(`select id, namespace, text, created_at as createdAt, importance, source
         from memories where id = ?`)
      .get(id);
    return row === undefined ? undefined : rowToRecord(row);
  }
  list(namespace) {
    const rows = this.db
      .prepare(`select id, namespace, text, created_at as createdAt, importance, source
         from memories where namespace = ? order by created_at desc, rowid desc`)
      .all(namespace);
    return rows.map((row) => rowToRecord(row));
  }
  count(namespaces) {
    if (namespaces.length === 0) return 0;
    const placeholders = namespaces.map(() => "?").join(", ");
    const row = this.db
      .prepare(`select count(*) as n from memories where namespace in (${placeholders})`)
      .get(...namespaces);
    return row === undefined ? 0 : asNumber(row["n"]);
  }
  close() {
    this.db.close();
  }
}
/**
 * Open the durable store, or the in-memory one with the reason attached. Never
 * throws: a runtime that cannot load `vec0` still gets working recall for the
 * session, which is a smaller loss than a memory feature that refuses to start.
 */
export async function openStore(path, dim) {
  try {
    return { store: await SqliteVecStore.open(path, dim) };
  } catch {
    const { probe, notice } = await selectNative("sqlite-vec");
    const line =
      notice ?? "natives: vector search unavailable - notes are kept for this session only";
    return { store: new InMemoryStore(), notice: `${line} (${probe.detail ?? "no detail"})` };
  }
}
