/**
 * sypi-memory/natives — package-owned native capability probing.
 *
 * The host does not expose its sqlite/openSqlite/selectNative seams through the
 * extension API, so this package owns the same probe-once, declare-the-fallback
 * behavior itself. Import success is not evidence: the extension is only as
 * good as the runtime actually doing the work, so each entry probes the real
 * dependency. `selectNative` remembers the settled answer per process so every
 * caller chooses the same way, and `resetNativeSelections` forgets it for
 * tests that re-probe under changed conditions.
 */
import { existsSync } from "node:fs";
import { platform } from "node:os";

/** What a probe observed. `ok` = the dependency did the work. */
export type ProbeStatus = "ok" | "degraded" | "failed";

export interface NativeProbe {
  readonly id: string;
  readonly status: ProbeStatus;
  /** The behaviour the probe ran. Never "it imported". */
  readonly exercised: string;
  /** Error text, or the observation that qualifies the status. */
  readonly detail?: string;
}

/** The answer a caller acts on: use the real path, or the declared fallback. */
export interface NativeSelection {
  readonly probe: NativeProbe;
  /** True when the dependency did its job here; false selects the fallback. */
  readonly available: boolean;
  /** The user-facing line to show when the fallback is selected. */
  readonly notice?: string;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ── sqlite driver ───────────────────────────────────────────────────

/** Everything a statement can be bound to. */
export type SqliteValue = string | number | bigint | Uint8Array | null;

export interface SqliteStatement {
  run(...params: readonly SqliteValue[]): {
    readonly changes: number | bigint;
    readonly lastInsertRowid: number | bigint;
  };
  get(...params: readonly SqliteValue[]): Record<string, unknown> | undefined;
  all(...params: readonly SqliteValue[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  /** One statement per call: Bun's driver ignores anything after the first. */
  exec(sql: string): void;
  loadExtension(path: string): void;
  close(): void;
}

/** Which builtin served the handle, and what it can do. */
export interface SqliteHandle {
  readonly db: SqliteDatabase;
  readonly runtime: "node" | "bun";
  /** True when `loadExtension` will work on this handle. */
  readonly extensions: boolean;
}

interface NodeSqliteModule {
  DatabaseSync: new (
    path: string,
    options?: { allowExtension?: boolean },
  ) => SqliteDatabase & { loadExtension(path: string): void };
}

interface BunStatement {
  run(...params: readonly SqliteValue[]): { changes: number; lastInsertRowid: number | bigint };
  get(...params: readonly SqliteValue[]): unknown;
  all(...params: readonly SqliteValue[]): unknown[];
}

interface BunDatabase {
  query(sql: string): BunStatement;
  run(sql: string): unknown;
  loadExtension(path: string): void;
  close(): void;
}

interface BunSqliteModule {
  Database: new (path: string) => BunDatabase;
}

/** Bun's driver returns plain objects already; the cast records that contract. */
function asRow(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function wrapBun(db: BunDatabase): SqliteDatabase {
  return {
    prepare(sql) {
      const statement = db.query(sql);
      return {
        run: (...params) => statement.run(...params),
        get: (...params) => asRow(statement.get(...params)),
        all: (...params) =>
          statement.all(...params).flatMap((row) => {
            const parsed = asRow(row);
            return parsed === undefined ? [] : [parsed];
          }),
      };
    },
    exec(sql) {
      db.run(sql);
    },
    loadExtension: (path) => db.loadExtension(path),
    close: () => db.close(),
  };
}

async function loadModule(specifier: string): Promise<unknown> {
  return import(specifier);
}

/**
 * Open (or create) a database. `extensions` on the result says whether the
 * caller may load `vec0`; it is false rather than fatal when the platform
 * cannot, so a vector store degrades to a scan instead of refusing to start.
 */
export async function openSqlite(path: string): Promise<SqliteHandle> {
  const failures: string[] = [];
  let nodeSqlite: NodeSqliteModule | undefined;
  try {
    nodeSqlite = (await loadModule(["node", "sqlite"].join(":"))) as NodeSqliteModule;
  } catch (error) {
    failures.push(`node:sqlite: ${message(error)}`);
  }
  if (nodeSqlite !== undefined) {
    return {
      db: new nodeSqlite.DatabaseSync(path, { allowExtension: true }),
      runtime: "node",
      extensions: true,
    };
  }
  let bunSqlite: BunSqliteModule | undefined;
  try {
    bunSqlite = (await loadModule(["bun", "sqlite"].join(":"))) as BunSqliteModule;
  } catch (error) {
    failures.push(`bun:sqlite: ${message(error)}`);
  }
  if (bunSqlite !== undefined) {
    // macOS is the only platform whose stock library refuses extensions; the
    // host's vendored libsqlite3 remedy stays host-owned, so a macOS Bun host
    // degrades to the pure-JS store rather than crashing.
    return {
      db: wrapBun(new bunSqlite.Database(path)),
      runtime: "bun",
      extensions: platform() !== "darwin",
    };
  }
  throw new Error(`no SQLite driver in this runtime (${failures.join("; ")})`);
}

// ── native libraries and probes ─────────────────────────────────────

/**
 * Where sqlite-vec's `vec0` lives, through this package's own dependency. The
 * npm resolver's answer is checked on disk before it is trusted.
 */
export async function sqliteVecLibrary(): Promise<string | undefined> {
  try {
    const mod: unknown = await import("sqlite-vec");
    const resolve = (mod as { getLoadablePath?: () => string }).getLoadablePath;
    if (typeof resolve !== "function") return undefined;
    const path = resolve();
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

function blob(values: readonly number[]): Uint8Array {
  return new Uint8Array(Float32Array.from(values).buffer);
}

/** Two orthogonal vectors, then a nearest-neighbour query that must rank the
 * matching one first — the extension is doing the distance work, not JavaScript. */
async function probeSqliteVec(): Promise<NativeProbe> {
  const id = "sqlite-vec";
  const exercised = "loaded vec0, indexed two vectors and ranked a nearest-neighbour query";
  try {
    const handle = await openSqlite(":memory:");
    try {
      if (!handle.extensions) {
        return {
          id,
          status: "degraded",
          exercised,
          detail: `${handle.runtime} on ${platform()} cannot load extensions`,
        };
      }
      const library = await sqliteVecLibrary();
      if (library === undefined) {
        return { id, status: "degraded", exercised, detail: "vec0 is not on this machine" };
      }
      handle.db.loadExtension(library);
      handle.db.exec(
        "create virtual table probe using vec0(embedding float[4] distance_metric=cosine)",
      );
      const insert = handle.db.prepare("insert into probe(rowid, embedding) values (?, ?)");
      insert.run(1n, blob([1, 0, 0, 0]));
      insert.run(2n, blob([0, 1, 0, 0]));
      const hits = handle.db
        .prepare("select rowid from probe where embedding match ? and k = ? order by distance")
        .all(blob([1, 0, 0, 0]), 2);
      const first = hits[0]?.["rowid"];
      const ok = hits.length === 2 && Number(first) === 1;
      return ok
        ? { id, status: "ok", exercised, detail: handle.runtime }
        : { id, status: "failed", exercised, detail: `ranked ${JSON.stringify(hits)}` };
    } finally {
      handle.db.close();
    }
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error) };
  }
}

/**
 * Push a deliberately invalid model through the session loader. The value is
 * the shape of the answer: the native runtime must reject it back into
 * JavaScript, because the failure this guards against is a native layer that
 * aborts the process instead. A real inference needs a model download and is
 * therefore not exercised here.
 */
async function probeOnnxRuntime(): Promise<NativeProbe> {
  const id = "onnxruntime";
  const exercised = "called the native session loader and required it to reject a bad model in JS";
  try {
    const mod: unknown = await import("onnxruntime-node");
    const runtime = ((mod as { default?: unknown }).default ?? mod) as {
      InferenceSession?: { create?: (bytes: Uint8Array) => Promise<unknown> };
    };
    const create = runtime.InferenceSession?.create;
    if (typeof create !== "function") {
      return { id, status: "failed", exercised, detail: "no InferenceSession.create" };
    }
    try {
      await create(new Uint8Array([0, 1, 2, 3]));
      return { id, status: "failed", exercised, detail: "a malformed model was accepted" };
    } catch (error) {
      return { id, status: "ok", exercised, detail: message(error).slice(0, 160) };
    }
  } catch (error) {
    return { id, status: "failed", exercised, detail: message(error).slice(0, 400) };
  }
}

/** The declared fallbacks, keyed by the same ids the probes answer for. */
const FALLBACKS: Readonly<Record<string, { powers: string; fallbackEffect: string }>> = {
  "sqlite-vec": {
    powers: "vector search over saved notes",
    fallbackEffect: "notes are searched in memory and are not kept between sessions",
  },
  onnxruntime: {
    powers: "on-device embeddings",
    fallbackEffect: "note capture and recall are off until an embedder is available",
  },
};

const PROBES: Readonly<Record<string, () => Promise<NativeProbe>>> = {
  "sqlite-vec": probeSqliteVec,
  onnxruntime: probeOnnxRuntime,
};

/** One line that states what happened and the next action. */
function degradationNotice(probe: NativeProbe): string | undefined {
  if (probe.status === "ok") return undefined;
  const fallback = FALLBACKS[probe.id];
  if (fallback === undefined) return undefined;
  return `natives: ${fallback.powers} unavailable - ${fallback.fallbackEffect}`;
}

const selections = new Map<string, Promise<NativeSelection>>();

function runSelection(id: string, runProbe: () => Promise<NativeProbe>): Promise<NativeSelection> {
  return (async (): Promise<NativeSelection> => {
    let probe: NativeProbe;
    try {
      probe = await runProbe();
    } catch (error) {
      probe = { id, status: "failed", exercised: "the probe itself", detail: message(error) };
    }
    if (probe.status === "ok") return { probe, available: true };
    const notice = degradationNotice(probe);
    return notice === undefined ? { probe, available: false } : { probe, available: false, notice };
  })();
}

/**
 * Probe once per process and remember the answer, so every caller choosing
 * between the real path and the declared fallback chooses the same way. Never
 * rejects: a probe that itself blows up reads as `failed`, which selects the
 * fallback — the crash this seam exists to prevent.
 */
export function selectNative(
  id: "sqlite-vec" | "onnxruntime",
  runProbe: (() => Promise<NativeProbe>) | undefined = PROBES[id],
): Promise<NativeSelection> {
  if (PROBES[id] === undefined) throw new Error(`no native dependency is registered as '${id}'`);
  let selection = selections.get(id);
  if (selection === undefined) {
    selection = runSelection(id, runProbe ?? PROBES[id]);
    selections.set(id, selection);
  }
  return selection;
}

/** Forget remembered selections, so tests can re-probe under changed conditions. */
export function resetNativeSelections(): void {
  selections.clear();
}
